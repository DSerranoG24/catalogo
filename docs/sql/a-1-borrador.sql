-- BORRADOR de A-0. NO APLICAR: no es una migración y no está en prisma/migrations.
-- Los siete pasos propuestos, cada uno en su transacción.
-- Contrato: docs/business-contract.md, sección 13. Probado solo en una base local desechable (23/12/2026).
-- Las dos líneas siguientes lo detienen si alguien lo ejecuta por error; para otro ensayo local, se quitan a mano.
\set ON_ERROR_STOP on
DO $$ BEGIN RAISE EXCEPTION 'BORRADOR_A0_NO_APLICAR'; END $$;


-- ===== borrador_negocios =====
-- BORRADOR de A-0, no aplicar. Paso 1: negocio y miembros. Cada usuario es dueño de un negocio con SU MISMO id.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE users IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
CREATE TYPE "BusinessRole" AS ENUM ('OWNER', 'ADMIN', 'SELLER', 'TECHNICIAN', 'STOCK', 'ACCOUNTANT');
CREATE TYPE "BusinessMemberStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TABLE businesses (
  id text PRIMARY KEY,
  "openedAt" timestamp(3), "closedAt" timestamp(3),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE business_members (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "businessId" text NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "userId" text NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  role "BusinessRole" NOT NULL, status "BusinessMemberStatus" NOT NULL DEFAULT 'ACTIVE',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0), "deactivatedAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT business_members_status_check CHECK ((status = 'INACTIVE') = ("deactivatedAt" IS NOT NULL)),
  CONSTRAINT "business_members_businessId_userId_key" UNIQUE ("businessId", "userId"));
CREATE INDEX "business_members_userId_status_idx" ON business_members ("userId", status);

-- La API anterior crea usuarios sin saber de negocios. Va antes del llenado: desde aquí nadie inserta usuarios hasta el COMMIT.
CREATE FUNCTION user_own_business() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO businesses (id, "openedAt", "createdAt") VALUES (NEW.id, CASE WHEN coalesce(current_setting('app.join_only', true), '') = 'on' THEN NULL ELSE CURRENT_TIMESTAMP END, NEW."createdAt");
  INSERT INTO business_members ("businessId", "userId", role) VALUES (NEW.id, NEW.id, 'OWNER');
  RETURN NEW;
END $$;
CREATE TRIGGER user_own_business AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION user_own_business();
-- El cierre de la API anterior marca al usuario: su negocio se cierra con él, salvo que ya tenga otro dueño activo.
CREATE FUNCTION user_closes_business() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE businesses b SET "closedAt" = NEW."closedAt", version = version + 1, "updatedAt" = CURRENT_TIMESTAMP WHERE b.id = NEW.id AND b."closedAt" IS NULL
    AND NOT EXISTS (SELECT 1 FROM business_members m WHERE m."businessId" = b.id AND m.role = 'OWNER' AND m.status = 'ACTIVE' AND m."userId" <> NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER user_closes_business AFTER UPDATE OF "closedAt" ON users FOR EACH ROW WHEN (OLD."closedAt" IS NULL AND NEW."closedAt" IS NOT NULL) EXECUTE FUNCTION user_closes_business();

INSERT INTO businesses (id, "openedAt", "closedAt", "createdAt") SELECT id, "createdAt", "closedAt", "createdAt" FROM users;
INSERT INTO business_members ("businessId", "userId", role, "createdAt") SELECT id, id, 'OWNER', "createdAt" FROM users;
DO $$ BEGIN
  IF (SELECT count(*) FROM users) <> (SELECT count(*) FROM businesses) OR (SELECT count(*) FROM users) <> (SELECT count(*) FROM business_members) THEN RAISE EXCEPTION 'A1_BACKFILL'; END IF;
END $$;
COMMIT;


-- ===== borrador_dueno_inventario =====
-- BORRADOR de A-0, no aplicar. Paso 2a: la propiedad de inventario apunta al negocio. Ninguna fila cambia: el id es el mismo.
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


-- ===== borrador_dueno_ventas =====
-- BORRADOR de A-0, no aplicar. Paso 2b: la propiedad de ventas apunta al negocio. Ninguna fila cambia: el id es el mismo.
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


-- ===== borrador_dueno_resto =====
-- BORRADOR de A-0, no aplicar. Paso 2c: la propiedad de resto apunta al negocio. Ninguna fila cambia: el id es el mismo.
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


-- ===== borrador_autor_es_miembro =====
-- BORRADOR de A-0, no aplicar. Paso 3: el autor de cada cambio es un miembro del negocio, y las reglas de cierre miran el negocio.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE users, "compatibility_events", "compatibility_sets", "customer_privacy_events", "device_brands", "device_models", "inventory_items", "inventory_unit_events", "item_compatibilities", "purchases", "service_order_costs", "service_order_events", "service_order_notes", "service_order_photos", "service_orders", "supplier_returns", "warranty_claim_events", "warranty_claims", businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
-- a) Quien actúa es miembro del negocio de la fila (activo o ya desactivado), no necesariamente su dueño.
ALTER TABLE item_compatibilities DROP CONSTRAINT "compatibility_review_valid";
ALTER TABLE item_compatibilities ADD CONSTRAINT "compatibility_review_valid" CHECK ((((status = 'VERIFIED'::"CompatibilityStatus") AND ("verifiedAt" IS NOT NULL) AND ("verifiedById" IS NOT NULL) AND ("evidenceType" IS NOT NULL) AND ((length(btrim((COALESCE("evidenceReference", ''::character varying))::text)) > 0) OR (length(btrim((COALESCE(note, ''::character varying))::text)) > 0))) OR ((status <> 'VERIFIED'::"CompatibilityStatus") AND ("verifiedAt" IS NULL) AND ("verifiedById" IS NULL))));
ALTER TABLE compatibility_events DROP CONSTRAINT "compatibility_event_valid";
ALTER TABLE compatibility_events ADD CONSTRAINT "compatibility_event_valid" CHECK (((jsonb_typeof(after) = 'object'::text) AND ((before IS NULL) OR (jsonb_typeof(before) = 'object'::text))));
ALTER TABLE device_brands DROP CONSTRAINT "device_brands_version_actor";
ALTER TABLE device_brands ADD CONSTRAINT "device_brands_version_actor" CHECK (((version > 0)));
ALTER TABLE device_models DROP CONSTRAINT "device_models_version_actor";
ALTER TABLE device_models ADD CONSTRAINT "device_models_version_actor" CHECK (((version > 0)));
ALTER TABLE compatibility_sets DROP CONSTRAINT "compatibility_sets_version_actor";
ALTER TABLE compatibility_sets ADD CONSTRAINT "compatibility_sets_version_actor" CHECK (((version > 0)));
ALTER TABLE item_compatibilities DROP CONSTRAINT "item_compatibilities_version_actor";
ALTER TABLE item_compatibilities ADD CONSTRAINT "item_compatibilities_version_actor" CHECK (((version > 0)));
ALTER TABLE customer_privacy_events DROP CONSTRAINT "customer_privacy_events_valid_check";
ALTER TABLE "compatibility_events" ADD CONSTRAINT "compatibility_events_actorId_member_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_events" VALIDATE CONSTRAINT "compatibility_events_actorId_member_fkey";
ALTER TABLE "compatibility_events" DROP CONSTRAINT "compatibility_events_actorId_fkey";
ALTER TABLE "compatibility_sets" ADD CONSTRAINT "compatibility_sets_createdById_member_fkey" FOREIGN KEY ("ownerId", "createdById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_sets" VALIDATE CONSTRAINT "compatibility_sets_createdById_member_fkey";
ALTER TABLE "compatibility_sets" DROP CONSTRAINT "compatibility_sets_createdById_fkey";
ALTER TABLE "compatibility_sets" ADD CONSTRAINT "compatibility_sets_updatedById_member_fkey" FOREIGN KEY ("ownerId", "updatedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "compatibility_sets" VALIDATE CONSTRAINT "compatibility_sets_updatedById_member_fkey";
ALTER TABLE "compatibility_sets" DROP CONSTRAINT "compatibility_sets_updatedById_fkey";
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_actorId_member_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "customer_privacy_events" VALIDATE CONSTRAINT "customer_privacy_events_actorId_member_fkey";
ALTER TABLE "customer_privacy_events" DROP CONSTRAINT "customer_privacy_events_actorId_fkey";
ALTER TABLE "device_brands" ADD CONSTRAINT "device_brands_createdById_member_fkey" FOREIGN KEY ("ownerId", "createdById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "device_brands" VALIDATE CONSTRAINT "device_brands_createdById_member_fkey";
ALTER TABLE "device_brands" DROP CONSTRAINT "device_brands_createdById_fkey";
ALTER TABLE "device_brands" ADD CONSTRAINT "device_brands_updatedById_member_fkey" FOREIGN KEY ("ownerId", "updatedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "device_brands" VALIDATE CONSTRAINT "device_brands_updatedById_member_fkey";
ALTER TABLE "device_brands" DROP CONSTRAINT "device_brands_updatedById_fkey";
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_createdById_member_fkey" FOREIGN KEY ("ownerId", "createdById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "device_models" VALIDATE CONSTRAINT "device_models_createdById_member_fkey";
ALTER TABLE "device_models" DROP CONSTRAINT "device_models_createdById_fkey";
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_updatedById_member_fkey" FOREIGN KEY ("ownerId", "updatedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "device_models" VALIDATE CONSTRAINT "device_models_updatedById_member_fkey";
ALTER TABLE "device_models" DROP CONSTRAINT "device_models_updatedById_fkey";
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_actorId_member_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_unit_events" VALIDATE CONSTRAINT "inventory_unit_events_actorId_member_fkey";
ALTER TABLE "inventory_unit_events" DROP CONSTRAINT "inventory_unit_events_actorId_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_createdById_member_fkey" FOREIGN KEY ("ownerId", "createdById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_createdById_member_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_createdById_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_updatedById_member_fkey" FOREIGN KEY ("ownerId", "updatedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_updatedById_member_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_updatedById_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_verifiedById_member_fkey" FOREIGN KEY ("ownerId", "verifiedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_verifiedById_member_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_verifiedById_fkey";
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_actorUserId_member_fkey" FOREIGN KEY ("ownerId", "actorUserId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "purchases" VALIDATE CONSTRAINT "purchases_actorUserId_member_fkey";
ALTER TABLE "purchases" DROP CONSTRAINT "purchases_actorUserId_fkey";
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_createdById_member_fkey" FOREIGN KEY ("ownerId", "createdById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "service_order_costs" VALIDATE CONSTRAINT "service_order_costs_createdById_member_fkey";
ALTER TABLE "service_order_costs" DROP CONSTRAINT "service_order_costs_createdById_fkey";
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_actorId_member_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "service_order_events" VALIDATE CONSTRAINT "service_order_events_actorId_member_fkey";
ALTER TABLE "service_order_events" DROP CONSTRAINT "service_order_events_actorId_fkey";
ALTER TABLE "service_order_notes" ADD CONSTRAINT "service_order_notes_authorId_member_fkey" FOREIGN KEY ("ownerId", "authorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "service_order_notes" VALIDATE CONSTRAINT "service_order_notes_authorId_member_fkey";
ALTER TABLE "service_order_notes" DROP CONSTRAINT "service_order_notes_authorId_fkey";
ALTER TABLE "service_order_photos" ADD CONSTRAINT "service_order_photos_createdById_member_fkey" FOREIGN KEY ("ownerId", "createdById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "service_order_photos" VALIDATE CONSTRAINT "service_order_photos_createdById_member_fkey";
ALTER TABLE "service_order_photos" DROP CONSTRAINT "service_order_photos_createdById_fkey";
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_createdById_member_fkey" FOREIGN KEY ("ownerId", "createdById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "service_orders" VALIDATE CONSTRAINT "service_orders_createdById_member_fkey";
ALTER TABLE "service_orders" DROP CONSTRAINT "service_orders_createdById_fkey";
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_actorUserId_member_fkey" FOREIGN KEY ("ownerId", "actorUserId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "supplier_returns" VALIDATE CONSTRAINT "supplier_returns_actorUserId_member_fkey";
ALTER TABLE "supplier_returns" DROP CONSTRAINT "supplier_returns_actorUserId_fkey";
ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_actorId_member_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "warranty_claim_events" VALIDATE CONSTRAINT "warranty_claim_events_actorId_member_fkey";
ALTER TABLE "warranty_claim_events" DROP CONSTRAINT "warranty_claim_events_actorId_fkey";
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_openedById_member_fkey" FOREIGN KEY ("ownerId", "openedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "warranty_claims" VALIDATE CONSTRAINT "warranty_claims_openedById_member_fkey";
ALTER TABLE "warranty_claims" DROP CONSTRAINT "warranty_claims_openedById_fkey";
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_resolvedById_member_fkey" FOREIGN KEY ("ownerId", "resolvedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "warranty_claims" VALIDATE CONSTRAINT "warranty_claims_resolvedById_member_fkey";
ALTER TABLE "warranty_claims" DROP CONSTRAINT "warranty_claims_resolvedById_fkey";
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_archivedById_member_fkey" FOREIGN KEY ("userId", "archivedById") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE "inventory_items" VALIDATE CONSTRAINT "inventory_items_archivedById_member_fkey";

-- b) Las funciones miran si el NEGOCIO está cerrado, y un lote lo aplica cualquier miembro.
CREATE OR REPLACE FUNCTION privacy_scope_allows(owner text, customer text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE scope text := privacy_scope();
BEGIN
  IF scope = '' OR owner IS NULL THEN RETURN false; END IF;
  IF scope = 'account:' || owner THEN
    RETURN EXISTS (SELECT 1 FROM businesses WHERE id = owner AND "closedAt" IS NOT NULL);
  END IF;
  IF customer IS NOT NULL AND scope = 'customer:' || owner || ':' || customer THEN
    RETURN EXISTS (SELECT 1 FROM customers WHERE id = customer AND "ownerId" = owner AND "anonymizedAt" IS NOT NULL);
  END IF;
  RETURN false;
END $function$;
CREATE OR REPLACE FUNCTION customer_privacy_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE scope text := privacy_scope();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."anonymizedAt" IS NOT NULL THEN RAISE EXCEPTION 'CUSTOMER_ANONYMIZED' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."anonymizedAt" IS NOT NULL THEN RAISE EXCEPTION 'CUSTOMER_ANONYMIZED' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW."anonymizedAt" IS NOT NULL THEN
    IF NOT (scope = 'customer:' || OLD."ownerId" || ':' || OLD."id"
            OR (scope = 'account:' || OLD."ownerId" AND EXISTS (SELECT 1 FROM businesses WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL))) THEN
      RAISE EXCEPTION 'CUSTOMER_PRIVACY_SCOPE' USING ERRCODE = '23514';
    END IF;
    IF NEW."fullName" IS DISTINCT FROM privacy_name() OR NEW."phone" IS DISTINCT FROM privacy_text(OLD."id")
       OR NEW."email" IS NOT NULL OR NEW."address" IS NOT NULL OR NEW."notes" IS NOT NULL OR NEW."archivedAt" IS NULL
       OR (NEW."id", NEW."ownerId", NEW."creditLimit", NEW."createdAt") IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."creditLimit", OLD."createdAt") THEN
      RAISE EXCEPTION 'CUSTOMER_PRIVACY_VALUES' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION store_operation_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM businesses WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'STORE_OPERATION_IMMUTABLE' USING ERRCODE = '23514';
END $function$;
CREATE OR REPLACE FUNCTION service_settings_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM businesses WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL) THEN RAISE EXCEPTION 'SERVICE_SETTINGS_IMMUTABLE' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF NEW."ownerId" <> OLD."ownerId" OR NEW."lastOrderNumber" - OLD."lastOrderNumber" NOT IN (0, 1) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_NUMBER' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION guard_closed_catalog_write()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
  PERFORM id FROM businesses WHERE id = owner_id FOR SHARE;
  IF EXISTS (SELECT 1 FROM businesses WHERE id = owner_id AND "closedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'ACCOUNT_CLOSED' USING ERRCODE = '23514';
  END IF;
  RETURN row_data;
END;
$function$;
CREATE OR REPLACE FUNCTION inventory_movement_audit()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE batch_owner TEXT; item_owner TEXT; operation_id TEXT;
BEGIN
  NEW.delta := NEW."resultingStock" - NEW."previousStock";
  IF NEW.origin = 'INVENTORY_BATCH' THEN
    SELECT "userId", "applyOperationId" INTO batch_owner, operation_id FROM inventory_batches WHERE id = NEW."batchId";
    SELECT "userId" INTO item_owner FROM inventory_items WHERE id = NEW."itemId";
    IF batch_owner IS DISTINCT FROM item_owner OR NOT EXISTS (SELECT 1 FROM business_members WHERE "businessId" = batch_owner AND "userId" = NEW."actorUserId") OR NEW."batchOperationId" IS DISTINCT FROM operation_id THEN
      RAISE EXCEPTION 'INVALID_INVENTORY_OWNER' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."actorUserId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM inventory_items i JOIN business_members m ON m."businessId" = i."userId" AND m."userId" = NEW."actorUserId" WHERE i.id = NEW."itemId") THEN
    RAISE EXCEPTION 'INVENTORY_MOVEMENT_ACTOR' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $function$;
COMMIT;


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
