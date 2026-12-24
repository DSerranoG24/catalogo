-- BORRADOR de A-0. NO APLICAR: no es una migración y no está en prisma/migrations.
-- Los pasos 4 (A-1c) y 5 (A-2c), cada uno en su transacción. Los pasos 1 a 3 ya son migraciones: 20261226100000 a 20261226140000 (A-1a).
-- Contrato: docs/business-contract.md, sección 13. Probado solo en una base local desechable (23/12/2026).
-- Las dos líneas siguientes lo detienen si alguien lo ejecuta por error; para otro ensayo local, se quitan a mano.
\set ON_ERROR_STOP on
DO $$ BEGIN RAISE EXCEPTION 'BORRADOR_A0_NO_APLICAR'; END $$;


-- ===== borrador_autor_nuevo =====
-- BORRADOR de A-0, no aplicar. Paso 4: autor en las tablas que hoy no lo guardan, y la actividad del negocio.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE "Sale", "SaleOperation", "SaleReturn", "compatibility_operations", "customer_credit_entries", "customer_opening_debts", "customer_receipts", "expense_events", "expense_operations", "expenses", "inventory_batches", "order_customer_operations", "purchase_operations", "receivable_due_date_changes", "recurring_expense_templates", "sale_money_operations", "sale_payment_entries", "scheduled_expense_payments", "store_operations", "supplier_credit_entries", "supplier_opening_debts", "supplier_payments", businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
-- Vacío = anterior a A-1 o escrito por la API anterior: lo hizo el dueño. El valor sale de la transacción (SET LOCAL app.actor_id).
ALTER TABLE "Sale" ADD COLUMN "actorId" text;
ALTER TABLE "Sale" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "Sale" VALIDATE CONSTRAINT "Sale_actorId_fkey";
ALTER TABLE "SaleOperation" ADD COLUMN "actorId" text;
ALTER TABLE "SaleOperation" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "SaleOperation" ADD CONSTRAINT "SaleOperation_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "SaleOperation" VALIDATE CONSTRAINT "SaleOperation_actorId_fkey";
ALTER TABLE "SaleReturn" ADD COLUMN "actorId" text;
ALTER TABLE "SaleReturn" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "SaleReturn" VALIDATE CONSTRAINT "SaleReturn_actorId_fkey";
ALTER TABLE "sale_payment_entries" ADD COLUMN "actorId" text;
ALTER TABLE "sale_payment_entries" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "sale_payment_entries" VALIDATE CONSTRAINT "sale_payment_entries_actorId_fkey";
ALTER TABLE "sale_money_operations" ADD COLUMN "actorId" text;
ALTER TABLE "sale_money_operations" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "sale_money_operations" ADD CONSTRAINT "sale_money_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "sale_money_operations" VALIDATE CONSTRAINT "sale_money_operations_actorId_fkey";
ALTER TABLE "customer_credit_entries" ADD COLUMN "actorId" text;
ALTER TABLE "customer_credit_entries" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_credit_entries" VALIDATE CONSTRAINT "customer_credit_entries_actorId_fkey";
ALTER TABLE "customer_receipts" ADD COLUMN "actorId" text;
ALTER TABLE "customer_receipts" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_receipts" VALIDATE CONSTRAINT "customer_receipts_actorId_fkey";
ALTER TABLE "customer_opening_debts" ADD COLUMN "actorId" text;
ALTER TABLE "customer_opening_debts" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "customer_opening_debts" ADD CONSTRAINT "customer_opening_debts_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_opening_debts" VALIDATE CONSTRAINT "customer_opening_debts_actorId_fkey";
ALTER TABLE "receivable_due_date_changes" ADD COLUMN "actorId" text;
ALTER TABLE "receivable_due_date_changes" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "receivable_due_date_changes" VALIDATE CONSTRAINT "receivable_due_date_changes_actorId_fkey";
ALTER TABLE "order_customer_operations" ADD COLUMN "actorId" text;
ALTER TABLE "order_customer_operations" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "order_customer_operations" ADD CONSTRAINT "order_customer_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "order_customer_operations" VALIDATE CONSTRAINT "order_customer_operations_actorId_fkey";
ALTER TABLE "expenses" ADD COLUMN "actorId" text;
ALTER TABLE "expenses" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expenses" VALIDATE CONSTRAINT "expenses_actorId_fkey";
ALTER TABLE "expense_operations" ADD COLUMN "actorId" text;
ALTER TABLE "expense_operations" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "expense_operations" ADD CONSTRAINT "expense_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expense_operations" VALIDATE CONSTRAINT "expense_operations_actorId_fkey";
ALTER TABLE "expense_events" ADD COLUMN "actorId" text;
ALTER TABLE "expense_events" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "expense_events" ADD CONSTRAINT "expense_events_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "expense_events" VALIDATE CONSTRAINT "expense_events_actorId_fkey";
ALTER TABLE "scheduled_expense_payments" ADD COLUMN "actorId" text;
ALTER TABLE "scheduled_expense_payments" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "scheduled_expense_payments" ADD CONSTRAINT "scheduled_expense_payments_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "scheduled_expense_payments" VALIDATE CONSTRAINT "scheduled_expense_payments_actorId_fkey";
ALTER TABLE "recurring_expense_templates" ADD COLUMN "actorId" text;
ALTER TABLE "recurring_expense_templates" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "recurring_expense_templates" ADD CONSTRAINT "recurring_expense_templates_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "recurring_expense_templates" VALIDATE CONSTRAINT "recurring_expense_templates_actorId_fkey";
ALTER TABLE "purchase_operations" ADD COLUMN "actorId" text;
ALTER TABLE "purchase_operations" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "purchase_operations" ADD CONSTRAINT "purchase_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "purchase_operations" VALIDATE CONSTRAINT "purchase_operations_actorId_fkey";
ALTER TABLE "supplier_payments" ADD COLUMN "actorId" text;
ALTER TABLE "supplier_payments" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_payments" VALIDATE CONSTRAINT "supplier_payments_actorId_fkey";
ALTER TABLE "supplier_opening_debts" ADD COLUMN "actorId" text;
ALTER TABLE "supplier_opening_debts" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "supplier_opening_debts" ADD CONSTRAINT "supplier_opening_debts_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_opening_debts" VALIDATE CONSTRAINT "supplier_opening_debts_actorId_fkey";
ALTER TABLE "supplier_credit_entries" ADD COLUMN "actorId" text;
ALTER TABLE "supplier_credit_entries" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "supplier_credit_entries" ADD CONSTRAINT "supplier_credit_entries_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_credit_entries" VALIDATE CONSTRAINT "supplier_credit_entries_actorId_fkey";
ALTER TABLE "store_operations" ADD COLUMN "actorId" text;
ALTER TABLE "store_operations" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "store_operations" ADD CONSTRAINT "store_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "store_operations" VALIDATE CONSTRAINT "store_operations_actorId_fkey";
ALTER TABLE "compatibility_operations" ADD COLUMN "actorId" text;
ALTER TABLE "compatibility_operations" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "compatibility_operations" ADD CONSTRAINT "compatibility_operations_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_operations" VALIDATE CONSTRAINT "compatibility_operations_actorId_fkey";
ALTER TABLE "inventory_batches" ADD COLUMN "actorId" text;
ALTER TABLE "inventory_batches" ALTER COLUMN "actorId" SET DEFAULT nullif(current_setting('app.actor_id', true), '');
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_actorId_fkey" FOREIGN KEY ("userId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_batches" VALIDATE CONSTRAINT "inventory_batches_actorId_fkey";
CREATE TABLE business_activity (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text, "businessId" text NOT NULL, "actorId" text NOT NULL,
  action varchar(60) NOT NULL CHECK (action ~ '^[A-Z][A-Z_]*$'), "entityKind" varchar(40) NOT NULL, "entityId" text, "operationId" text,
  "occurredAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT business_activity_actor_fkey FOREIGN KEY ("businessId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT);
CREATE INDEX "business_activity_businessId_occurredAt_id_idx" ON business_activity ("businessId", "occurredAt" DESC, id);
CREATE INDEX "business_activity_businessId_actorId_occurredAt_idx" ON business_activity ("businessId", "actorId", "occurredAt" DESC);
COMMIT;


-- ===== borrador_permisos_modulos =====
-- BORRADOR de A-0, no aplicar. Paso 5: invitaciones, permisos ajustados y módulos.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
CREATE TYPE "BusinessInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');
CREATE TABLE business_invitations (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text, "businessId" text NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  email varchar(254), role "BusinessRole" NOT NULL CHECK (role <> 'OWNER'), "tokenHash" varchar(64) UNIQUE CHECK ("tokenHash" ~ '^[a-f0-9]{64}$'),
  status "BusinessInvitationStatus" NOT NULL DEFAULT 'PENDING', "expiresAt" timestamp(3) NOT NULL, "invitedById" text NOT NULL, "acceptedById" text, "closedAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT business_invitations_state_check CHECK ((status = 'PENDING') = ("closedAt" IS NULL) AND (status = 'ACCEPTED') = ("acceptedById" IS NOT NULL) AND (status <> 'PENDING' OR (email IS NOT NULL AND "tokenHash" IS NOT NULL))),
  CONSTRAINT business_invitations_inviter_fkey FOREIGN KEY ("businessId", "invitedById") REFERENCES business_members("businessId", "userId"),
  CONSTRAINT business_invitations_accepted_fkey FOREIGN KEY ("businessId", "acceptedById") REFERENCES business_members("businessId", "userId"));
CREATE UNIQUE INDEX business_invitations_one_pending ON business_invitations ("businessId", email) WHERE status = 'PENDING';
CREATE TABLE business_role_permissions (
  "businessId" text NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT, role "BusinessRole" NOT NULL CHECK (role NOT IN ('OWNER')),
  permission varchar(60) NOT NULL, allowed boolean NOT NULL, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("businessId", role, permission));
ALTER TABLE businesses ADD COLUMN profile varchar(30), ADD COLUMN "disabledModules" text[] NOT NULL DEFAULT '{}', ADD COLUMN "accessVersion" integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT businesses_modules_check CHECK ("disabledModules" <@ ARRAY['SELL','INVENTORY','STORE','SERVICE','PARTS','PURCHASES','EXPENSES','CREDIT','TECH_FIELDS']::text[]);
ALTER TABLE business_members ADD COLUMN "displayName" varchar(80);
COMMIT;
