-- Inventario, I-8a: general photos of a reference (docs/inventory-v2-contract.md, 9.12). One transaction.
--   inventory_product_images: new. Up to 8 per reference (trigger), one main (partial unique index), the owner's reference (FK).
--   Copy: every reference with "primaryImageId" gets one general main photo with the same file (no file is copied). The photo of the
--     variant is not touched: the variant keeps it as its own.
--   inventory_products."primaryImageId" stays; after I-8a no code reads or writes it (its removal is a pending debt).
-- Nothing else changes: sales, stock, prices and variant photos stay as they are.
BEGIN;
-- Fail fast instead of queueing behind a long transaction.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "inventory_product_images" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "alt" VARCHAR(200),
    "position" INTEGER NOT NULL DEFAULT 0,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_product_images_pkey" PRIMARY KEY ("id"),
    -- The API keeps the positions 0..n-1, n at most 8.
    CONSTRAINT "inventory_product_images_position_check" CHECK ("position" BETWEEN 0 AND 7),
    CONSTRAINT "inventory_product_images_path_check" CHECK (length(btrim("storagePath")) > 0)
);

CREATE INDEX "inventory_product_images_productId_isPrimary_position_idx" ON "inventory_product_images"("productId", "isPrimary", "position");
CREATE INDEX "inventory_product_images_ownerId_idx" ON "inventory_product_images"("ownerId");
-- Whether another row still names a file (variant photo, other reference) before removing it from Storage.
CREATE INDEX "inventory_product_images_storagePath_idx" ON "inventory_product_images"("storagePath");
CREATE UNIQUE INDEX "inventory_product_images_productId_storagePath_key" ON "inventory_product_images"("productId", "storagePath");
-- One main photo per reference.
CREATE UNIQUE INDEX "inventory_product_images_one_primary" ON "inventory_product_images"("productId") WHERE "isPrimary";

ALTER TABLE "inventory_product_images" ADD CONSTRAINT "inventory_product_images_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_product_images" ADD CONSTRAINT "inventory_product_images_productId_ownerId_fkey" FOREIGN KEY ("productId", "ownerId") REFERENCES "inventory_products"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- At most 8 photos per reference. The API locks the reference before adding one, so two writers do not race past the limit.
CREATE FUNCTION inventory_product_images_limit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "inventory_product_images" WHERE "productId" = NEW."productId") > 8 THEN
    RAISE EXCEPTION 'INVENTORY_PRODUCT_IMAGE_LIMIT' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER inventory_product_images_limit AFTER INSERT OR UPDATE OF "productId" ON "inventory_product_images"
  FOR EACH ROW EXECUTE FUNCTION inventory_product_images_limit();

-- The existing main photo of each reference becomes its general main photo (same file, same alt).
INSERT INTO "inventory_product_images" ("id", "ownerId", "productId", "storagePath", "alt", "position", "isPrimary", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, p."ownerId", p."id", img."storagePath", left(img."alt", 200), 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  FROM "inventory_products" p
  JOIN "InventoryItemImage" img ON img."id" = p."primaryImageId";

COMMIT;
