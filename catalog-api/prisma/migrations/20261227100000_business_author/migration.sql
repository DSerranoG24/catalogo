-- A-1c: quién hizo cada cosa. Autor en las 22 tablas que no lo guardaban, y la actividad del negocio (business_activity).
-- Contrato: docs/business-contract.md, 8 y 13. Runbook: docs/despliegue-a-1c.md. No cambia ni borra ninguna fila existente. Vuelta atrás: docs/sql/a-1c-vuelta.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE "Sale", "SaleOperation", "SaleReturn", "sale_payment_entries", "sale_money_operations", "customer_credit_entries", "customer_receipts", "customer_opening_debts", "receivable_due_date_changes", "order_customer_operations", "expenses", "expense_operations", "expense_events", "scheduled_expense_payments", "recurring_expense_templates", "purchase_operations", "supplier_payments", "supplier_opening_debts", "supplier_credit_entries", "store_operations", "compatibility_operations", "inventory_batches", businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
-- a) "actorId" vacío = anterior a A-1c, escrito por la API anterior o hecho por el sistema. La columna se crea vacía y solo después recibe su
-- valor por defecto, así que ninguna fila se reescribe ni gana un autor. El valor sale de la transacción (set_config local de app.actor_id).
CREATE FUNCTION app_actor_id() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.actor_id', true), '') $$;
ALTER TABLE "Sale" ADD COLUMN "actorId" text;
ALTER TABLE "Sale" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "Sale" VALIDATE CONSTRAINT "Sale_actorId_fkey";
ALTER TABLE "SaleOperation" ADD COLUMN "actorId" text;
ALTER TABLE "SaleOperation" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "SaleOperation" ADD CONSTRAINT "SaleOperation_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "SaleOperation" VALIDATE CONSTRAINT "SaleOperation_actorId_fkey";
ALTER TABLE "SaleReturn" ADD COLUMN "actorId" text;
ALTER TABLE "SaleReturn" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "SaleReturn" VALIDATE CONSTRAINT "SaleReturn_actorId_fkey";
ALTER TABLE "sale_payment_entries" ADD COLUMN "actorId" text;
ALTER TABLE "sale_payment_entries" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "sale_payment_entries" VALIDATE CONSTRAINT "sale_payment_entries_actorId_fkey";
ALTER TABLE "sale_money_operations" ADD COLUMN "actorId" text;
ALTER TABLE "sale_money_operations" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "sale_money_operations" ADD CONSTRAINT "sale_money_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "sale_money_operations" VALIDATE CONSTRAINT "sale_money_operations_actorId_fkey";
ALTER TABLE "customer_credit_entries" ADD COLUMN "actorId" text;
ALTER TABLE "customer_credit_entries" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_credit_entries" VALIDATE CONSTRAINT "customer_credit_entries_actorId_fkey";
ALTER TABLE "customer_receipts" ADD COLUMN "actorId" text;
ALTER TABLE "customer_receipts" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_receipts" VALIDATE CONSTRAINT "customer_receipts_actorId_fkey";
ALTER TABLE "customer_opening_debts" ADD COLUMN "actorId" text;
ALTER TABLE "customer_opening_debts" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "customer_opening_debts" ADD CONSTRAINT "customer_opening_debts_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_opening_debts" VALIDATE CONSTRAINT "customer_opening_debts_actorId_fkey";
ALTER TABLE "receivable_due_date_changes" ADD COLUMN "actorId" text;
ALTER TABLE "receivable_due_date_changes" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "receivable_due_date_changes" VALIDATE CONSTRAINT "receivable_due_date_changes_actorId_fkey";
ALTER TABLE "order_customer_operations" ADD COLUMN "actorId" text;
ALTER TABLE "order_customer_operations" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "order_customer_operations" ADD CONSTRAINT "order_customer_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "order_customer_operations" VALIDATE CONSTRAINT "order_customer_operations_actorId_fkey";
ALTER TABLE "expenses" ADD COLUMN "actorId" text;
ALTER TABLE "expenses" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expenses" VALIDATE CONSTRAINT "expenses_actorId_fkey";
ALTER TABLE "expense_operations" ADD COLUMN "actorId" text;
ALTER TABLE "expense_operations" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "expense_operations" ADD CONSTRAINT "expense_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expense_operations" VALIDATE CONSTRAINT "expense_operations_actorId_fkey";
ALTER TABLE "expense_events" ADD COLUMN "actorId" text;
ALTER TABLE "expense_events" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "expense_events" ADD CONSTRAINT "expense_events_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expense_events" VALIDATE CONSTRAINT "expense_events_actorId_fkey";
ALTER TABLE "scheduled_expense_payments" ADD COLUMN "actorId" text;
ALTER TABLE "scheduled_expense_payments" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "scheduled_expense_payments" ADD CONSTRAINT "scheduled_expense_payments_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "scheduled_expense_payments" VALIDATE CONSTRAINT "scheduled_expense_payments_actorId_fkey";
ALTER TABLE "recurring_expense_templates" ADD COLUMN "actorId" text;
ALTER TABLE "recurring_expense_templates" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "recurring_expense_templates" ADD CONSTRAINT "recurring_expense_templates_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "recurring_expense_templates" VALIDATE CONSTRAINT "recurring_expense_templates_actorId_fkey";
ALTER TABLE "purchase_operations" ADD COLUMN "actorId" text;
ALTER TABLE "purchase_operations" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "purchase_operations" ADD CONSTRAINT "purchase_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "purchase_operations" VALIDATE CONSTRAINT "purchase_operations_actorId_fkey";
ALTER TABLE "supplier_payments" ADD COLUMN "actorId" text;
ALTER TABLE "supplier_payments" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_payments" VALIDATE CONSTRAINT "supplier_payments_actorId_fkey";
ALTER TABLE "supplier_opening_debts" ADD COLUMN "actorId" text;
ALTER TABLE "supplier_opening_debts" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "supplier_opening_debts" ADD CONSTRAINT "supplier_opening_debts_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_opening_debts" VALIDATE CONSTRAINT "supplier_opening_debts_actorId_fkey";
ALTER TABLE "supplier_credit_entries" ADD COLUMN "actorId" text;
ALTER TABLE "supplier_credit_entries" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "supplier_credit_entries" ADD CONSTRAINT "supplier_credit_entries_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_credit_entries" VALIDATE CONSTRAINT "supplier_credit_entries_actorId_fkey";
ALTER TABLE "store_operations" ADD COLUMN "actorId" text;
ALTER TABLE "store_operations" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "store_operations" ADD CONSTRAINT "store_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "store_operations" VALIDATE CONSTRAINT "store_operations_actorId_fkey";
ALTER TABLE "compatibility_operations" ADD COLUMN "actorId" text;
ALTER TABLE "compatibility_operations" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "compatibility_operations" ADD CONSTRAINT "compatibility_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_operations" VALIDATE CONSTRAINT "compatibility_operations_actorId_fkey";
ALTER TABLE "inventory_batches" ADD COLUMN "actorId" text;
ALTER TABLE "inventory_batches" ALTER COLUMN "actorId" SET DEFAULT app_actor_id();
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_batches" VALIDATE CONSTRAINT "inventory_batches_actorId_fkey";
-- b) Lo que no deja rastro en ninguna otra tabla. Solo ids y nombres fijos de la acción: la base no admite espacios ni textos.
CREATE TABLE business_activity (
  id text NOT NULL DEFAULT (gen_random_uuid())::text,
  "businessId" text NOT NULL,
  "actorId" text NOT NULL,
  action varchar(60) NOT NULL,
  "entityKind" varchar(40) NOT NULL,
  "entityId" varchar(64),
  "operationId" varchar(64),
  "occurredAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "business_activity_pkey" PRIMARY KEY (id),
  CONSTRAINT "business_activity_valid" CHECK (action ~ '^[A-Z][A-Z_]*$' AND "entityKind" ~ '^[A-Z][A-Z_]*$' AND "entityId" ~ '^[A-Za-z0-9_-]+$' AND "operationId" ~ '^[A-Za-z0-9_-]+$'),
  CONSTRAINT "business_activity_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "business_activity_actorId_fkey" FOREIGN KEY ("businessId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "business_activity_businessId_occurredAt_id_idx" ON business_activity ("businessId", "occurredAt" DESC, id);
CREATE INDEX "business_activity_businessId_actorId_occurredAt_idx" ON business_activity ("businessId", "actorId", "occurredAt" DESC);
-- c) Inmutable. Solo la limpieza de un negocio cerrado la borra (S-3): privacy_delete_ok gana esta tabla.
CREATE OR REPLACE FUNCTION privacy_delete_ok(tbl text, o jsonb) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE owner text := coalesce(o ->> 'ownerId', o ->> 'businessId'); customer text; legacy boolean;
BEGIN
  IF privacy_scope() = '' THEN RETURN false; END IF;
  IF tbl NOT IN ('sale_money_operations', 'expense_operations', 'expense_events', 'compatibility_operations', 'compatibility_events', 'purchase_operations', 'business_activity') THEN RETURN false; END IF;
  IF privacy_scope_allows(owner, NULL) THEN RETURN true; END IF;
  legacy := (o -> 'responseSnapshot' ->> 'receiptFormat') IS DISTINCT FROM '2';
  IF tbl = 'sale_money_operations' THEN customer := privacy_resource_customer(owner, o ->> 'resourceId');
  ELSIF tbl = 'compatibility_operations' AND o ->> 'resourceKind' LIKE 'WARRANTY_CLAIM%' THEN customer := privacy_claim_customer(o ->> 'resourceId');
  END IF;
  RETURN customer IS NOT NULL AND legacy AND privacy_scope_allows(owner, customer);
END $$;
CREATE FUNCTION business_activity_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' AND privacy_delete_ok('business_activity', to_jsonb(OLD)) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'BUSINESS_ACTIVITY_IMMUTABLE' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER business_activity_guard BEFORE UPDATE OR DELETE ON business_activity FOR EACH ROW EXECUTE FUNCTION business_activity_guard();
CREATE TRIGGER business_activity_no_truncate BEFORE TRUNCATE ON business_activity FOR EACH STATEMENT EXECUTE FUNCTION business_activity_guard();
COMMIT;
