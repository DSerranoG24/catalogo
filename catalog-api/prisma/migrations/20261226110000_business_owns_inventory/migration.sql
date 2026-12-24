-- A-1a, paso 2 de 5: la propiedad del inventario pasa de la persona al negocio. El id es el mismo: solo cambia a qué tabla apunta la FK.
-- Contrato: docs/business-contract.md, 13. Runbook: docs/despliegue-a-1a.md. No cambia ni borra ninguna fila existente. Vuelta atrás: docs/sql/a-1a-vuelta.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE users, "compatibility_events", "compatibility_operations", "compatibility_sets", "device_brands", "device_models", "inventory_batches", "inventory_categories", "inventory_items", "inventory_product_images", "inventory_products", "inventory_units", "inventory_workbooks", "item_compatibilities", businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
ALTER TABLE "compatibility_events" ADD CONSTRAINT "compatibility_events_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_operations" ADD CONSTRAINT "compatibility_operations_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_sets" ADD CONSTRAINT "compatibility_sets_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "device_brands" ADD CONSTRAINT "device_brands_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_userId_business_fkey" FOREIGN KEY ("userId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_categories" ADD CONSTRAINT "inventory_categories_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_userId_business_fkey" FOREIGN KEY ("userId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_product_images" ADD CONSTRAINT "inventory_product_images_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_products" ADD CONSTRAINT "inventory_products_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_units" ADD CONSTRAINT "inventory_units_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_workbooks" ADD CONSTRAINT "inventory_workbooks_userId_business_fkey" FOREIGN KEY ("userId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_events" VALIDATE CONSTRAINT "compatibility_events_ownerId_business_fkey";
ALTER TABLE "compatibility_events" DROP CONSTRAINT "compatibility_events_ownerId_fkey";
ALTER TABLE "compatibility_operations" VALIDATE CONSTRAINT "compatibility_operations_ownerId_business_fkey";
ALTER TABLE "compatibility_operations" DROP CONSTRAINT "compatibility_operations_ownerId_fkey";
ALTER TABLE "compatibility_sets" VALIDATE CONSTRAINT "compatibility_sets_ownerId_business_fkey";
ALTER TABLE "compatibility_sets" DROP CONSTRAINT "compatibility_sets_ownerId_fkey";
ALTER TABLE "device_brands" VALIDATE CONSTRAINT "device_brands_ownerId_business_fkey";
ALTER TABLE "device_brands" DROP CONSTRAINT "device_brands_ownerId_fkey";
ALTER TABLE "device_models" VALIDATE CONSTRAINT "device_models_ownerId_business_fkey";
ALTER TABLE "device_models" DROP CONSTRAINT "device_models_ownerId_fkey";
ALTER TABLE "inventory_batches" VALIDATE CONSTRAINT "inventory_batches_userId_business_fkey";
ALTER TABLE "inventory_batches" DROP CONSTRAINT "inventory_batches_userId_fkey";
ALTER TABLE "inventory_categories" VALIDATE CONSTRAINT "inventory_categories_ownerId_business_fkey";
ALTER TABLE "inventory_categories" DROP CONSTRAINT "inventory_categories_ownerId_fkey";
ALTER TABLE "inventory_items" VALIDATE CONSTRAINT "inventory_items_userId_business_fkey";
ALTER TABLE "inventory_items" DROP CONSTRAINT "inventory_items_userId_fkey";
ALTER TABLE "inventory_product_images" VALIDATE CONSTRAINT "inventory_product_images_ownerId_business_fkey";
ALTER TABLE "inventory_product_images" DROP CONSTRAINT "inventory_product_images_ownerId_fkey";
ALTER TABLE "inventory_products" VALIDATE CONSTRAINT "inventory_products_ownerId_business_fkey";
ALTER TABLE "inventory_products" DROP CONSTRAINT "inventory_products_ownerId_fkey";
ALTER TABLE "inventory_units" VALIDATE CONSTRAINT "inventory_units_ownerId_business_fkey";
ALTER TABLE "inventory_units" DROP CONSTRAINT "inventory_units_ownerId_fkey";
ALTER TABLE "inventory_workbooks" VALIDATE CONSTRAINT "inventory_workbooks_userId_business_fkey";
ALTER TABLE "inventory_workbooks" DROP CONSTRAINT "inventory_workbooks_userId_fkey";
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_ownerId_business_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_ownerId_fkey";
-- La FK nueva hereda el nombre de la antigua: es el que espera Prisma y el que comprueban las consultas previas ya escritas.
ALTER TABLE "compatibility_events" RENAME CONSTRAINT "compatibility_events_ownerId_business_fkey" TO "compatibility_events_ownerId_fkey";
ALTER TABLE "compatibility_operations" RENAME CONSTRAINT "compatibility_operations_ownerId_business_fkey" TO "compatibility_operations_ownerId_fkey";
ALTER TABLE "compatibility_sets" RENAME CONSTRAINT "compatibility_sets_ownerId_business_fkey" TO "compatibility_sets_ownerId_fkey";
ALTER TABLE "device_brands" RENAME CONSTRAINT "device_brands_ownerId_business_fkey" TO "device_brands_ownerId_fkey";
ALTER TABLE "device_models" RENAME CONSTRAINT "device_models_ownerId_business_fkey" TO "device_models_ownerId_fkey";
ALTER TABLE "inventory_batches" RENAME CONSTRAINT "inventory_batches_userId_business_fkey" TO "inventory_batches_userId_fkey";
ALTER TABLE "inventory_categories" RENAME CONSTRAINT "inventory_categories_ownerId_business_fkey" TO "inventory_categories_ownerId_fkey";
ALTER TABLE "inventory_items" RENAME CONSTRAINT "inventory_items_userId_business_fkey" TO "inventory_items_userId_fkey";
ALTER TABLE "inventory_product_images" RENAME CONSTRAINT "inventory_product_images_ownerId_business_fkey" TO "inventory_product_images_ownerId_fkey";
ALTER TABLE "inventory_products" RENAME CONSTRAINT "inventory_products_ownerId_business_fkey" TO "inventory_products_ownerId_fkey";
ALTER TABLE "inventory_units" RENAME CONSTRAINT "inventory_units_ownerId_business_fkey" TO "inventory_units_ownerId_fkey";
ALTER TABLE "inventory_workbooks" RENAME CONSTRAINT "inventory_workbooks_userId_business_fkey" TO "inventory_workbooks_userId_fkey";
ALTER TABLE "item_compatibilities" RENAME CONSTRAINT "item_compatibilities_ownerId_business_fkey" TO "item_compatibilities_ownerId_fkey";
COMMIT;
