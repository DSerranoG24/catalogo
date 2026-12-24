-- A-1a, paso 3 de 5: la propiedad de ventas y Cartera pasa de la persona al negocio. El id es el mismo: solo cambia a qué tabla apunta la FK.
-- Contrato: docs/business-contract.md, 13. Runbook: docs/despliegue-a-1a.md. No cambia ni borra ninguna fila existente. Vuelta atrás: docs/sql/a-1a-vuelta.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE users, "Sale", "SaleOperation", "SaleReturn", "customer_credit_entries", "customer_opening_debts", "customer_privacy_events", "customer_receipts", "customers", "order_customer_operations", "receivable_due_date_changes", "receivable_settings", "sale_money_operations", "sale_payment_entries", "warranty_claims", businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_userId_business_fkey" FOREIGN KEY ("userId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "SaleOperation" ADD CONSTRAINT "SaleOperation_userId_business_fkey" FOREIGN KEY ("userId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_userId_business_fkey" FOREIGN KEY ("userId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_opening_debts" ADD CONSTRAINT "customer_opening_debts_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customers" ADD CONSTRAINT "customers_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "order_customer_operations" ADD CONSTRAINT "order_customer_operations_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "receivable_settings" ADD CONSTRAINT "receivable_settings_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "sale_money_operations" ADD CONSTRAINT "sale_money_operations_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_ownerId_business_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "Sale" VALIDATE CONSTRAINT "Sale_userId_business_fkey";
ALTER TABLE "Sale" DROP CONSTRAINT "Sale_userId_fkey";
ALTER TABLE "SaleOperation" VALIDATE CONSTRAINT "SaleOperation_userId_business_fkey";
ALTER TABLE "SaleOperation" DROP CONSTRAINT "SaleOperation_userId_fkey";
ALTER TABLE "SaleReturn" VALIDATE CONSTRAINT "SaleReturn_userId_business_fkey";
ALTER TABLE "SaleReturn" DROP CONSTRAINT "SaleReturn_userId_fkey";
ALTER TABLE "customer_credit_entries" VALIDATE CONSTRAINT "customer_credit_entries_ownerId_business_fkey";
ALTER TABLE "customer_credit_entries" DROP CONSTRAINT "customer_credit_entries_ownerId_fkey";
ALTER TABLE "customer_opening_debts" VALIDATE CONSTRAINT "customer_opening_debts_ownerId_business_fkey";
ALTER TABLE "customer_opening_debts" DROP CONSTRAINT "customer_opening_debts_ownerId_fkey";
ALTER TABLE "customer_privacy_events" VALIDATE CONSTRAINT "customer_privacy_events_ownerId_business_fkey";
ALTER TABLE "customer_privacy_events" DROP CONSTRAINT "customer_privacy_events_ownerId_fkey";
ALTER TABLE "customer_receipts" VALIDATE CONSTRAINT "customer_receipts_ownerId_business_fkey";
ALTER TABLE "customer_receipts" DROP CONSTRAINT "customer_receipts_ownerId_fkey";
ALTER TABLE "customers" VALIDATE CONSTRAINT "customers_ownerId_business_fkey";
ALTER TABLE "customers" DROP CONSTRAINT "customers_ownerId_fkey";
ALTER TABLE "order_customer_operations" VALIDATE CONSTRAINT "order_customer_operations_ownerId_business_fkey";
ALTER TABLE "order_customer_operations" DROP CONSTRAINT "order_customer_operations_ownerId_fkey";
ALTER TABLE "receivable_due_date_changes" VALIDATE CONSTRAINT "receivable_due_date_changes_ownerId_business_fkey";
ALTER TABLE "receivable_due_date_changes" DROP CONSTRAINT "receivable_due_date_changes_ownerId_fkey";
ALTER TABLE "receivable_settings" VALIDATE CONSTRAINT "receivable_settings_ownerId_business_fkey";
ALTER TABLE "receivable_settings" DROP CONSTRAINT "receivable_settings_ownerId_fkey";
ALTER TABLE "sale_money_operations" VALIDATE CONSTRAINT "sale_money_operations_ownerId_business_fkey";
ALTER TABLE "sale_money_operations" DROP CONSTRAINT "sale_money_operations_ownerId_fkey";
ALTER TABLE "sale_payment_entries" VALIDATE CONSTRAINT "sale_payment_entries_ownerId_business_fkey";
ALTER TABLE "sale_payment_entries" DROP CONSTRAINT "sale_payment_entries_ownerId_fkey";
ALTER TABLE "warranty_claims" VALIDATE CONSTRAINT "warranty_claims_ownerId_business_fkey";
ALTER TABLE "warranty_claims" DROP CONSTRAINT "warranty_claims_ownerId_fkey";
-- La FK nueva hereda el nombre de la antigua: es el que espera Prisma y el que comprueban las consultas previas ya escritas.
ALTER TABLE "Sale" RENAME CONSTRAINT "Sale_userId_business_fkey" TO "Sale_userId_fkey";
ALTER TABLE "SaleOperation" RENAME CONSTRAINT "SaleOperation_userId_business_fkey" TO "SaleOperation_userId_fkey";
ALTER TABLE "SaleReturn" RENAME CONSTRAINT "SaleReturn_userId_business_fkey" TO "SaleReturn_userId_fkey";
ALTER TABLE "customer_credit_entries" RENAME CONSTRAINT "customer_credit_entries_ownerId_business_fkey" TO "customer_credit_entries_ownerId_fkey";
ALTER TABLE "customer_opening_debts" RENAME CONSTRAINT "customer_opening_debts_ownerId_business_fkey" TO "customer_opening_debts_ownerId_fkey";
ALTER TABLE "customer_privacy_events" RENAME CONSTRAINT "customer_privacy_events_ownerId_business_fkey" TO "customer_privacy_events_ownerId_fkey";
ALTER TABLE "customer_receipts" RENAME CONSTRAINT "customer_receipts_ownerId_business_fkey" TO "customer_receipts_ownerId_fkey";
ALTER TABLE "customers" RENAME CONSTRAINT "customers_ownerId_business_fkey" TO "customers_ownerId_fkey";
ALTER TABLE "order_customer_operations" RENAME CONSTRAINT "order_customer_operations_ownerId_business_fkey" TO "order_customer_operations_ownerId_fkey";
ALTER TABLE "receivable_due_date_changes" RENAME CONSTRAINT "receivable_due_date_changes_ownerId_business_fkey" TO "receivable_due_date_changes_ownerId_fkey";
ALTER TABLE "receivable_settings" RENAME CONSTRAINT "receivable_settings_ownerId_business_fkey" TO "receivable_settings_ownerId_fkey";
ALTER TABLE "sale_money_operations" RENAME CONSTRAINT "sale_money_operations_ownerId_business_fkey" TO "sale_money_operations_ownerId_fkey";
ALTER TABLE "sale_payment_entries" RENAME CONSTRAINT "sale_payment_entries_ownerId_business_fkey" TO "sale_payment_entries_ownerId_fkey";
ALTER TABLE "warranty_claims" RENAME CONSTRAINT "warranty_claims_ownerId_business_fkey" TO "warranty_claims_ownerId_fkey";
COMMIT;
