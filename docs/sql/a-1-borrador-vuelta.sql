-- BORRADOR de A-0. NO APLICAR: no es una migración y no está en prisma/migrations.
-- La vuelta atrás de los pasos 5 y 4, en orden inverso. La de los pasos 3 a 1 está en a-1a-vuelta.sql. Puede fallar si otra persona ya escribió algo o si hay un segundo negocio: el contrato dice hasta cuándo se puede volver.
-- Contrato: docs/business-contract.md, sección 13. Probado solo en una base local desechable (23/12/2026).
-- Las dos líneas siguientes lo detienen si alguien lo ejecuta por error; para otro ensayo local, se quitan a mano.
\set ON_ERROR_STOP on
DO $$ BEGIN RAISE EXCEPTION 'BORRADOR_A0_NO_APLICAR'; END $$;


-- ===== vuelta del paso 5 (A-2c) =====
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

DROP TABLE business_role_permissions;
DROP TABLE business_invitations;
ALTER TABLE "business_members" DROP COLUMN "displayName";
ALTER TABLE businesses DROP COLUMN profile, DROP COLUMN "disabledModules", DROP COLUMN "accessVersion";
DROP TYPE "BusinessInvitationStatus";
COMMIT;


-- ===== vuelta del paso 4 (A-1c) =====
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

ALTER TABLE "Sale" DROP CONSTRAINT "Sale_actorId_fkey";
ALTER TABLE "SaleOperation" DROP CONSTRAINT "SaleOperation_actorId_fkey";
ALTER TABLE "SaleReturn" DROP CONSTRAINT "SaleReturn_actorId_fkey";
ALTER TABLE "sale_payment_entries" DROP CONSTRAINT "sale_payment_entries_actorId_fkey";
ALTER TABLE "sale_money_operations" DROP CONSTRAINT "sale_money_operations_actorId_fkey";
ALTER TABLE "customer_credit_entries" DROP CONSTRAINT "customer_credit_entries_actorId_fkey";
ALTER TABLE "customer_receipts" DROP CONSTRAINT "customer_receipts_actorId_fkey";
ALTER TABLE "customer_opening_debts" DROP CONSTRAINT "customer_opening_debts_actorId_fkey";
ALTER TABLE "receivable_due_date_changes" DROP CONSTRAINT "receivable_due_date_changes_actorId_fkey";
ALTER TABLE "order_customer_operations" DROP CONSTRAINT "order_customer_operations_actorId_fkey";
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_actorId_fkey";
ALTER TABLE "expense_operations" DROP CONSTRAINT "expense_operations_actorId_fkey";
ALTER TABLE "expense_events" DROP CONSTRAINT "expense_events_actorId_fkey";
ALTER TABLE "scheduled_expense_payments" DROP CONSTRAINT "scheduled_expense_payments_actorId_fkey";
ALTER TABLE "recurring_expense_templates" DROP CONSTRAINT "recurring_expense_templates_actorId_fkey";
ALTER TABLE "purchase_operations" DROP CONSTRAINT "purchase_operations_actorId_fkey";
ALTER TABLE "supplier_payments" DROP CONSTRAINT "supplier_payments_actorId_fkey";
ALTER TABLE "supplier_opening_debts" DROP CONSTRAINT "supplier_opening_debts_actorId_fkey";
ALTER TABLE "supplier_credit_entries" DROP CONSTRAINT "supplier_credit_entries_actorId_fkey";
ALTER TABLE "store_operations" DROP CONSTRAINT "store_operations_actorId_fkey";
ALTER TABLE "compatibility_operations" DROP CONSTRAINT "compatibility_operations_actorId_fkey";
ALTER TABLE "inventory_batches" DROP CONSTRAINT "inventory_batches_actorId_fkey";
DROP TABLE business_activity;
ALTER TABLE "Sale" DROP COLUMN "actorId";
ALTER TABLE "SaleOperation" DROP COLUMN "actorId";
ALTER TABLE "SaleReturn" DROP COLUMN "actorId";
ALTER TABLE "sale_payment_entries" DROP COLUMN "actorId";
ALTER TABLE "sale_money_operations" DROP COLUMN "actorId";
ALTER TABLE "customer_credit_entries" DROP COLUMN "actorId";
ALTER TABLE "customer_receipts" DROP COLUMN "actorId";
ALTER TABLE "customer_opening_debts" DROP COLUMN "actorId";
ALTER TABLE "receivable_due_date_changes" DROP COLUMN "actorId";
ALTER TABLE "order_customer_operations" DROP COLUMN "actorId";
ALTER TABLE "expenses" DROP COLUMN "actorId";
ALTER TABLE "expense_operations" DROP COLUMN "actorId";
ALTER TABLE "expense_events" DROP COLUMN "actorId";
ALTER TABLE "scheduled_expense_payments" DROP COLUMN "actorId";
ALTER TABLE "recurring_expense_templates" DROP COLUMN "actorId";
ALTER TABLE "purchase_operations" DROP COLUMN "actorId";
ALTER TABLE "supplier_payments" DROP COLUMN "actorId";
ALTER TABLE "supplier_opening_debts" DROP COLUMN "actorId";
ALTER TABLE "supplier_credit_entries" DROP COLUMN "actorId";
ALTER TABLE "store_operations" DROP COLUMN "actorId";
ALTER TABLE "compatibility_operations" DROP COLUMN "actorId";
ALTER TABLE "inventory_batches" DROP COLUMN "actorId";
COMMIT;
