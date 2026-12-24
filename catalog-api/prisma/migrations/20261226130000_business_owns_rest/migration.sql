-- A-1a, paso 4 de 5: la propiedad del resto (tienda, gastos, compras, taller) pasa de la persona al negocio. El id es el mismo: solo cambia a qué tabla apunta la FK.
-- Contrato: docs/business-contract.md, 13. Runbook: docs/despliegue-a-1a.md. No cambia ni borra ninguna fila existente. Vuelta atrás: docs/sql/a-1a-vuelta.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE users, "business_profiles", "catalogs", "expense_categories", "expense_events", "expense_operations", "expenses", "purchase_operations", "purchases", "recurring_expense_templates", "scheduled_expense_payments", "service_orders", "service_settings", "store_operations", "supplier_returns", "suppliers", businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_userId_business_fkey" FOREIGN KEY ("userId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expense_events" ADD CONSTRAINT "expense_events_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expense_operations" ADD CONSTRAINT "expense_operations_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "purchase_operations" ADD CONSTRAINT "purchase_operations_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "recurring_expense_templates" ADD CONSTRAINT "recurring_expense_templates_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "scheduled_expense_payments" ADD CONSTRAINT "scheduled_expense_payments_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "service_settings" ADD CONSTRAINT "service_settings_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "store_operations" ADD CONSTRAINT "store_operations_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "business_profiles" VALIDATE CONSTRAINT "business_profiles_ownerId_business_fkey";
ALTER TABLE "business_profiles" DROP CONSTRAINT "business_profiles_ownerId_fkey";
ALTER TABLE "catalogs" VALIDATE CONSTRAINT "catalogs_userId_business_fkey";
ALTER TABLE "catalogs" DROP CONSTRAINT "catalogs_userId_fkey";
ALTER TABLE "expense_categories" VALIDATE CONSTRAINT "expense_categories_ownerId_business_fkey";
ALTER TABLE "expense_categories" DROP CONSTRAINT "expense_categories_ownerId_fkey";
ALTER TABLE "expense_events" VALIDATE CONSTRAINT "expense_events_ownerId_business_fkey";
ALTER TABLE "expense_events" DROP CONSTRAINT "expense_events_ownerId_fkey";
ALTER TABLE "expense_operations" VALIDATE CONSTRAINT "expense_operations_ownerId_business_fkey";
ALTER TABLE "expense_operations" DROP CONSTRAINT "expense_operations_ownerId_fkey";
ALTER TABLE "expenses" VALIDATE CONSTRAINT "expenses_ownerId_business_fkey";
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_ownerId_fkey";
ALTER TABLE "purchase_operations" VALIDATE CONSTRAINT "purchase_operations_ownerId_business_fkey";
ALTER TABLE "purchase_operations" DROP CONSTRAINT "purchase_operations_ownerId_fkey";
ALTER TABLE "purchases" VALIDATE CONSTRAINT "purchases_ownerId_business_fkey";
ALTER TABLE "purchases" DROP CONSTRAINT "purchases_ownerId_fkey";
ALTER TABLE "recurring_expense_templates" VALIDATE CONSTRAINT "recurring_expense_templates_ownerId_business_fkey";
ALTER TABLE "recurring_expense_templates" DROP CONSTRAINT "recurring_expense_templates_ownerId_fkey";
ALTER TABLE "scheduled_expense_payments" VALIDATE CONSTRAINT "scheduled_expense_payments_ownerId_business_fkey";
ALTER TABLE "scheduled_expense_payments" DROP CONSTRAINT "scheduled_expense_payments_ownerId_fkey";
ALTER TABLE "service_orders" VALIDATE CONSTRAINT "service_orders_ownerId_business_fkey";
ALTER TABLE "service_orders" DROP CONSTRAINT "service_orders_ownerId_fkey";
ALTER TABLE "service_settings" VALIDATE CONSTRAINT "service_settings_ownerId_business_fkey";
ALTER TABLE "service_settings" DROP CONSTRAINT "service_settings_ownerId_fkey";
ALTER TABLE "store_operations" VALIDATE CONSTRAINT "store_operations_ownerId_business_fkey";
ALTER TABLE "store_operations" DROP CONSTRAINT "store_operations_ownerId_fkey";
ALTER TABLE "supplier_returns" VALIDATE CONSTRAINT "supplier_returns_ownerId_business_fkey";
ALTER TABLE "supplier_returns" DROP CONSTRAINT "supplier_returns_ownerId_fkey";
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_ownerId_business_fkey";
ALTER TABLE "suppliers" DROP CONSTRAINT "suppliers_ownerId_fkey";
-- La FK nueva hereda el nombre de la antigua: es el que espera Prisma y el que comprueban las consultas previas ya escritas.
ALTER TABLE "business_profiles" RENAME CONSTRAINT "business_profiles_ownerId_business_fkey" TO "business_profiles_ownerId_fkey";
ALTER TABLE "catalogs" RENAME CONSTRAINT "catalogs_userId_business_fkey" TO "catalogs_userId_fkey";
ALTER TABLE "expense_categories" RENAME CONSTRAINT "expense_categories_ownerId_business_fkey" TO "expense_categories_ownerId_fkey";
ALTER TABLE "expense_events" RENAME CONSTRAINT "expense_events_ownerId_business_fkey" TO "expense_events_ownerId_fkey";
ALTER TABLE "expense_operations" RENAME CONSTRAINT "expense_operations_ownerId_business_fkey" TO "expense_operations_ownerId_fkey";
ALTER TABLE "expenses" RENAME CONSTRAINT "expenses_ownerId_business_fkey" TO "expenses_ownerId_fkey";
ALTER TABLE "purchase_operations" RENAME CONSTRAINT "purchase_operations_ownerId_business_fkey" TO "purchase_operations_ownerId_fkey";
ALTER TABLE "purchases" RENAME CONSTRAINT "purchases_ownerId_business_fkey" TO "purchases_ownerId_fkey";
ALTER TABLE "recurring_expense_templates" RENAME CONSTRAINT "recurring_expense_templates_ownerId_business_fkey" TO "recurring_expense_templates_ownerId_fkey";
ALTER TABLE "scheduled_expense_payments" RENAME CONSTRAINT "scheduled_expense_payments_ownerId_business_fkey" TO "scheduled_expense_payments_ownerId_fkey";
ALTER TABLE "service_orders" RENAME CONSTRAINT "service_orders_ownerId_business_fkey" TO "service_orders_ownerId_fkey";
ALTER TABLE "service_settings" RENAME CONSTRAINT "service_settings_ownerId_business_fkey" TO "service_settings_ownerId_fkey";
ALTER TABLE "store_operations" RENAME CONSTRAINT "store_operations_ownerId_business_fkey" TO "store_operations_ownerId_fkey";
ALTER TABLE "supplier_returns" RENAME CONSTRAINT "supplier_returns_ownerId_business_fkey" TO "supplier_returns_ownerId_fkey";
ALTER TABLE "suppliers" RENAME CONSTRAINT "suppliers_ownerId_business_fkey" TO "suppliers_ownerId_fkey";
COMMIT;
