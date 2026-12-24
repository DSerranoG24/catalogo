-- Vuelta atrás de A-1c. NO forma parte del despliegue normal: para volver a la API anterior NO hace falta (funciona con la migración aplicada).
-- Solo se usa si la propia base diera un problema, con volcado reciente y siguiendo docs/despliegue-a-1c.md, 7.
-- SE PIERDE quién hizo cada cosa desde que se aplicó, y la actividad. Ningún otro dato cambia. Marca la migración como revertida, así que
-- después se puede volver a aplicar con `migrate deploy`.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE "Sale", "SaleOperation", "SaleReturn", "sale_payment_entries", "sale_money_operations", "customer_credit_entries", "customer_receipts", "customer_opening_debts", "receivable_due_date_changes", "order_customer_operations", "expenses", "expense_operations", "expense_events", "scheduled_expense_payments", "recurring_expense_templates", "purchase_operations", "supplier_payments", "supplier_opening_debts", "supplier_credit_entries", "store_operations", "compatibility_operations", "inventory_batches", business_activity, businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
DROP TABLE business_activity;
DROP FUNCTION business_activity_guard();
CREATE OR REPLACE FUNCTION privacy_delete_ok(tbl text, o jsonb) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE owner text := o ->> 'ownerId'; customer text; legacy boolean;
BEGIN
  IF privacy_scope() = '' THEN RETURN false; END IF;
  IF tbl NOT IN ('sale_money_operations', 'expense_operations', 'expense_events', 'compatibility_operations', 'compatibility_events', 'purchase_operations') THEN RETURN false; END IF;
  IF privacy_scope_allows(owner, NULL) THEN RETURN true; END IF;
  legacy := (o -> 'responseSnapshot' ->> 'receiptFormat') IS DISTINCT FROM '2';
  IF tbl = 'sale_money_operations' THEN customer := privacy_resource_customer(owner, o ->> 'resourceId');
  ELSIF tbl = 'compatibility_operations' AND o ->> 'resourceKind' LIKE 'WARRANTY_CLAIM%' THEN customer := privacy_claim_customer(o ->> 'resourceId');
  END IF;
  RETURN customer IS NOT NULL AND legacy AND privacy_scope_allows(owner, customer);
END $$;
ALTER TABLE "Sale" DROP CONSTRAINT "Sale_actorId_fkey";
ALTER TABLE "Sale" DROP COLUMN "actorId";
ALTER TABLE "SaleOperation" DROP CONSTRAINT "SaleOperation_actorId_fkey";
ALTER TABLE "SaleOperation" DROP COLUMN "actorId";
ALTER TABLE "SaleReturn" DROP CONSTRAINT "SaleReturn_actorId_fkey";
ALTER TABLE "SaleReturn" DROP COLUMN "actorId";
ALTER TABLE "sale_payment_entries" DROP CONSTRAINT "sale_payment_entries_actorId_fkey";
ALTER TABLE "sale_payment_entries" DROP COLUMN "actorId";
ALTER TABLE "sale_money_operations" DROP CONSTRAINT "sale_money_operations_actorId_fkey";
ALTER TABLE "sale_money_operations" DROP COLUMN "actorId";
ALTER TABLE "customer_credit_entries" DROP CONSTRAINT "customer_credit_entries_actorId_fkey";
ALTER TABLE "customer_credit_entries" DROP COLUMN "actorId";
ALTER TABLE "customer_receipts" DROP CONSTRAINT "customer_receipts_actorId_fkey";
ALTER TABLE "customer_receipts" DROP COLUMN "actorId";
ALTER TABLE "customer_opening_debts" DROP CONSTRAINT "customer_opening_debts_actorId_fkey";
ALTER TABLE "customer_opening_debts" DROP COLUMN "actorId";
ALTER TABLE "receivable_due_date_changes" DROP CONSTRAINT "receivable_due_date_changes_actorId_fkey";
ALTER TABLE "receivable_due_date_changes" DROP COLUMN "actorId";
ALTER TABLE "order_customer_operations" DROP CONSTRAINT "order_customer_operations_actorId_fkey";
ALTER TABLE "order_customer_operations" DROP COLUMN "actorId";
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_actorId_fkey";
ALTER TABLE "expenses" DROP COLUMN "actorId";
ALTER TABLE "expense_operations" DROP CONSTRAINT "expense_operations_actorId_fkey";
ALTER TABLE "expense_operations" DROP COLUMN "actorId";
ALTER TABLE "expense_events" DROP CONSTRAINT "expense_events_actorId_fkey";
ALTER TABLE "expense_events" DROP COLUMN "actorId";
ALTER TABLE "scheduled_expense_payments" DROP CONSTRAINT "scheduled_expense_payments_actorId_fkey";
ALTER TABLE "scheduled_expense_payments" DROP COLUMN "actorId";
ALTER TABLE "recurring_expense_templates" DROP CONSTRAINT "recurring_expense_templates_actorId_fkey";
ALTER TABLE "recurring_expense_templates" DROP COLUMN "actorId";
ALTER TABLE "purchase_operations" DROP CONSTRAINT "purchase_operations_actorId_fkey";
ALTER TABLE "purchase_operations" DROP COLUMN "actorId";
ALTER TABLE "supplier_payments" DROP CONSTRAINT "supplier_payments_actorId_fkey";
ALTER TABLE "supplier_payments" DROP COLUMN "actorId";
ALTER TABLE "supplier_opening_debts" DROP CONSTRAINT "supplier_opening_debts_actorId_fkey";
ALTER TABLE "supplier_opening_debts" DROP COLUMN "actorId";
ALTER TABLE "supplier_credit_entries" DROP CONSTRAINT "supplier_credit_entries_actorId_fkey";
ALTER TABLE "supplier_credit_entries" DROP COLUMN "actorId";
ALTER TABLE "store_operations" DROP CONSTRAINT "store_operations_actorId_fkey";
ALTER TABLE "store_operations" DROP COLUMN "actorId";
ALTER TABLE "compatibility_operations" DROP CONSTRAINT "compatibility_operations_actorId_fkey";
ALTER TABLE "compatibility_operations" DROP COLUMN "actorId";
ALTER TABLE "inventory_batches" DROP CONSTRAINT "inventory_batches_actorId_fkey";
ALTER TABLE "inventory_batches" DROP COLUMN "actorId";
DROP FUNCTION app_actor_id();
UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261227100000_business_author' AND rolled_back_at IS NULL;
COMMIT;
