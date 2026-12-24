-- Vuelta atrás de A-1a, del paso 5 al 1. NO forma parte del despliegue normal: para volver a la API anterior NO hace falta (funciona con
-- la migración aplicada). Solo se usa si la propia base diera un problema, con volcado reciente y siguiendo docs/despliegue-a-1a.md, 7.
-- Cada paso es una transacción y marca su migración como revertida, así que después se puede volver a aplicar con `migrate deploy`.
-- Deja de ser posible en cuanto exista un segundo miembro o un segundo negocio: el primer bloque lo comprueba y se detiene.

-- ===== Paso 5: 20261226140000_business_actor_member =====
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
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM business_members WHERE "userId" <> "businessId") OR EXISTS (SELECT 1 FROM businesses b WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = b.id)) THEN RAISE EXCEPTION 'A1_YA_HAY_EQUIPO'; END IF;
END $$;

ALTER TABLE "item_compatibilities" DROP CONSTRAINT "compatibility_review_valid";
ALTER TABLE "compatibility_events" DROP CONSTRAINT "compatibility_event_valid";
ALTER TABLE "device_brands" DROP CONSTRAINT "device_brands_version_actor";
ALTER TABLE "device_models" DROP CONSTRAINT "device_models_version_actor";
ALTER TABLE "compatibility_sets" DROP CONSTRAINT "compatibility_sets_version_actor";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_version_actor";
ALTER TABLE "compatibility_events" DROP CONSTRAINT "compatibility_events_actorId_fkey";
ALTER TABLE "compatibility_sets" DROP CONSTRAINT "compatibility_sets_createdById_fkey";
ALTER TABLE "compatibility_sets" DROP CONSTRAINT "compatibility_sets_updatedById_fkey";
ALTER TABLE "customer_privacy_events" DROP CONSTRAINT "customer_privacy_events_actorId_fkey";
ALTER TABLE "device_brands" DROP CONSTRAINT "device_brands_createdById_fkey";
ALTER TABLE "device_brands" DROP CONSTRAINT "device_brands_updatedById_fkey";
ALTER TABLE "device_models" DROP CONSTRAINT "device_models_createdById_fkey";
ALTER TABLE "device_models" DROP CONSTRAINT "device_models_updatedById_fkey";
ALTER TABLE "inventory_unit_events" DROP CONSTRAINT "inventory_unit_events_actorId_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_createdById_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_updatedById_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_verifiedById_fkey";
ALTER TABLE "purchases" DROP CONSTRAINT "purchases_actorUserId_fkey";
ALTER TABLE "service_order_costs" DROP CONSTRAINT "service_order_costs_createdById_fkey";
ALTER TABLE "service_order_events" DROP CONSTRAINT "service_order_events_actorId_fkey";
ALTER TABLE "service_order_notes" DROP CONSTRAINT "service_order_notes_authorId_fkey";
ALTER TABLE "service_order_photos" DROP CONSTRAINT "service_order_photos_createdById_fkey";
ALTER TABLE "service_orders" DROP CONSTRAINT "service_orders_createdById_fkey";
ALTER TABLE "supplier_returns" DROP CONSTRAINT "supplier_returns_actorUserId_fkey";
ALTER TABLE "warranty_claim_events" DROP CONSTRAINT "warranty_claim_events_actorId_fkey";
ALTER TABLE "warranty_claims" DROP CONSTRAINT "warranty_claims_openedById_fkey";
ALTER TABLE "warranty_claims" DROP CONSTRAINT "warranty_claims_resolvedById_fkey";
ALTER TABLE "inventory_items" DROP CONSTRAINT "inventory_items_archivedById_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "compatibility_review_valid" CHECK ((((status = 'VERIFIED'::"CompatibilityStatus") AND ("verifiedAt" IS NOT NULL) AND ("verifiedById" IS NOT NULL) AND ("verifiedById" = "ownerId") AND ("evidenceType" IS NOT NULL) AND ((length(btrim((COALESCE("evidenceReference", ''::character varying))::text)) > 0) OR (length(btrim((COALESCE(note, ''::character varying))::text)) > 0))) OR ((status <> 'VERIFIED'::"CompatibilityStatus") AND ("verifiedAt" IS NULL) AND ("verifiedById" IS NULL)))) NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "compatibility_review_valid";
ALTER TABLE "compatibility_events" ADD CONSTRAINT "compatibility_event_valid" CHECK ((("actorId" = "ownerId") AND (jsonb_typeof(after) = 'object'::text) AND ((before IS NULL) OR (jsonb_typeof(before) = 'object'::text)))) NOT VALID;
ALTER TABLE "compatibility_events" VALIDATE CONSTRAINT "compatibility_event_valid";
ALTER TABLE "device_brands" ADD CONSTRAINT "device_brands_version_actor" CHECK (((version > 0) AND ("createdById" = "ownerId") AND ("updatedById" = "ownerId"))) NOT VALID;
ALTER TABLE "device_brands" VALIDATE CONSTRAINT "device_brands_version_actor";
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_version_actor" CHECK (((version > 0) AND ("createdById" = "ownerId") AND ("updatedById" = "ownerId"))) NOT VALID;
ALTER TABLE "device_models" VALIDATE CONSTRAINT "device_models_version_actor";
ALTER TABLE "compatibility_sets" ADD CONSTRAINT "compatibility_sets_version_actor" CHECK (((version > 0) AND ("createdById" = "ownerId") AND ("updatedById" = "ownerId"))) NOT VALID;
ALTER TABLE "compatibility_sets" VALIDATE CONSTRAINT "compatibility_sets_version_actor";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_version_actor" CHECK (((version > 0) AND ("createdById" = "ownerId") AND ("updatedById" = "ownerId"))) NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_version_actor";
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_valid_check" CHECK (("actorId" = "ownerId")) NOT VALID;
ALTER TABLE "customer_privacy_events" VALIDATE CONSTRAINT "customer_privacy_events_valid_check";
ALTER TABLE "compatibility_events" ADD CONSTRAINT "compatibility_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "compatibility_events" VALIDATE CONSTRAINT "compatibility_events_actorId_fkey";
ALTER TABLE "compatibility_sets" ADD CONSTRAINT "compatibility_sets_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "compatibility_sets" VALIDATE CONSTRAINT "compatibility_sets_createdById_fkey";
ALTER TABLE "compatibility_sets" ADD CONSTRAINT "compatibility_sets_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "compatibility_sets" VALIDATE CONSTRAINT "compatibility_sets_updatedById_fkey";
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "customer_privacy_events" VALIDATE CONSTRAINT "customer_privacy_events_actorId_fkey";
ALTER TABLE "device_brands" ADD CONSTRAINT "device_brands_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "device_brands" VALIDATE CONSTRAINT "device_brands_createdById_fkey";
ALTER TABLE "device_brands" ADD CONSTRAINT "device_brands_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "device_brands" VALIDATE CONSTRAINT "device_brands_updatedById_fkey";
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "device_models" VALIDATE CONSTRAINT "device_models_createdById_fkey";
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "device_models" VALIDATE CONSTRAINT "device_models_updatedById_fkey";
ALTER TABLE "inventory_unit_events" ADD CONSTRAINT "inventory_unit_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "inventory_unit_events" VALIDATE CONSTRAINT "inventory_unit_events_actorId_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_createdById_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_updatedById_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_verifiedById_fkey";
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "purchases" VALIDATE CONSTRAINT "purchases_actorUserId_fkey";
ALTER TABLE "service_order_costs" ADD CONSTRAINT "service_order_costs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "service_order_costs" VALIDATE CONSTRAINT "service_order_costs_createdById_fkey";
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "service_order_events" VALIDATE CONSTRAINT "service_order_events_actorId_fkey";
ALTER TABLE "service_order_notes" ADD CONSTRAINT "service_order_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "service_order_notes" VALIDATE CONSTRAINT "service_order_notes_authorId_fkey";
ALTER TABLE "service_order_photos" ADD CONSTRAINT "service_order_photos_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "service_order_photos" VALIDATE CONSTRAINT "service_order_photos_createdById_fkey";
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "service_orders" VALIDATE CONSTRAINT "service_orders_createdById_fkey";
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "supplier_returns" VALIDATE CONSTRAINT "supplier_returns_actorUserId_fkey";
ALTER TABLE "warranty_claim_events" ADD CONSTRAINT "warranty_claim_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "warranty_claim_events" VALIDATE CONSTRAINT "warranty_claim_events_actorId_fkey";
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "warranty_claims" VALIDATE CONSTRAINT "warranty_claims_openedById_fkey";
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "warranty_claims" VALIDATE CONSTRAINT "warranty_claims_resolvedById_fkey";
CREATE OR REPLACE FUNCTION privacy_scope_allows(owner text, customer text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE scope text := privacy_scope();
BEGIN
  IF scope = '' OR owner IS NULL THEN RETURN false; END IF;
  IF scope = 'account:' || owner THEN
    RETURN EXISTS (SELECT 1 FROM users WHERE id = owner AND "closedAt" IS NOT NULL);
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
            OR (scope = 'account:' || OLD."ownerId" AND EXISTS (SELECT 1 FROM users WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL))) THEN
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
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM users WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'STORE_OPERATION_IMMUTABLE' USING ERRCODE = '23514';
END $function$;
CREATE OR REPLACE FUNCTION service_settings_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL) THEN RAISE EXCEPTION 'SERVICE_SETTINGS_IMMUTABLE' USING ERRCODE = '23514'; END IF;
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
  PERFORM id FROM users WHERE id = owner_id FOR SHARE;
  IF EXISTS (SELECT 1 FROM account_closure_jobs WHERE "userId" = owner_id) THEN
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
    IF batch_owner IS DISTINCT FROM item_owner OR NEW."actorUserId" IS DISTINCT FROM batch_owner OR NEW."batchOperationId" IS DISTINCT FROM operation_id THEN
      RAISE EXCEPTION 'INVALID_INVENTORY_OWNER' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $function$;
UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261226140000_business_actor_member' AND rolled_back_at IS NULL;
COMMIT;

-- ===== Paso 4: 20261226130000_business_owns_rest =====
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

ALTER TABLE "business_profiles" DROP CONSTRAINT "business_profiles_ownerId_fkey";
ALTER TABLE "catalogs" DROP CONSTRAINT "catalogs_userId_fkey";
ALTER TABLE "expense_categories" DROP CONSTRAINT "expense_categories_ownerId_fkey";
ALTER TABLE "expense_events" DROP CONSTRAINT "expense_events_ownerId_fkey";
ALTER TABLE "expense_operations" DROP CONSTRAINT "expense_operations_ownerId_fkey";
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_ownerId_fkey";
ALTER TABLE "purchase_operations" DROP CONSTRAINT "purchase_operations_ownerId_fkey";
ALTER TABLE "purchases" DROP CONSTRAINT "purchases_ownerId_fkey";
ALTER TABLE "recurring_expense_templates" DROP CONSTRAINT "recurring_expense_templates_ownerId_fkey";
ALTER TABLE "scheduled_expense_payments" DROP CONSTRAINT "scheduled_expense_payments_ownerId_fkey";
ALTER TABLE "service_orders" DROP CONSTRAINT "service_orders_ownerId_fkey";
ALTER TABLE "service_settings" DROP CONSTRAINT "service_settings_ownerId_fkey";
ALTER TABLE "store_operations" DROP CONSTRAINT "store_operations_ownerId_fkey";
ALTER TABLE "supplier_returns" DROP CONSTRAINT "supplier_returns_ownerId_fkey";
ALTER TABLE "suppliers" DROP CONSTRAINT "suppliers_ownerId_fkey";
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "business_profiles" VALIDATE CONSTRAINT "business_profiles_ownerId_fkey";
ALTER TABLE "catalogs" ADD CONSTRAINT "catalogs_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE "catalogs" VALIDATE CONSTRAINT "catalogs_userId_fkey";
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "expense_categories" VALIDATE CONSTRAINT "expense_categories_ownerId_fkey";
ALTER TABLE "expense_events" ADD CONSTRAINT "expense_events_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "expense_events" VALIDATE CONSTRAINT "expense_events_ownerId_fkey";
ALTER TABLE "expense_operations" ADD CONSTRAINT "expense_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "expense_operations" VALIDATE CONSTRAINT "expense_operations_ownerId_fkey";
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "expenses" VALIDATE CONSTRAINT "expenses_ownerId_fkey";
ALTER TABLE "purchase_operations" ADD CONSTRAINT "purchase_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "purchase_operations" VALIDATE CONSTRAINT "purchase_operations_ownerId_fkey";
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "purchases" VALIDATE CONSTRAINT "purchases_ownerId_fkey";
ALTER TABLE "recurring_expense_templates" ADD CONSTRAINT "recurring_expense_templates_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "recurring_expense_templates" VALIDATE CONSTRAINT "recurring_expense_templates_ownerId_fkey";
ALTER TABLE "scheduled_expense_payments" ADD CONSTRAINT "scheduled_expense_payments_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "scheduled_expense_payments" VALIDATE CONSTRAINT "scheduled_expense_payments_ownerId_fkey";
ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "service_orders" VALIDATE CONSTRAINT "service_orders_ownerId_fkey";
ALTER TABLE "service_settings" ADD CONSTRAINT "service_settings_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "service_settings" VALIDATE CONSTRAINT "service_settings_ownerId_fkey";
ALTER TABLE "store_operations" ADD CONSTRAINT "store_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "store_operations" VALIDATE CONSTRAINT "store_operations_ownerId_fkey";
ALTER TABLE "supplier_returns" ADD CONSTRAINT "supplier_returns_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "supplier_returns" VALIDATE CONSTRAINT "supplier_returns_ownerId_fkey";
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "suppliers" VALIDATE CONSTRAINT "suppliers_ownerId_fkey";
UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261226130000_business_owns_rest' AND rolled_back_at IS NULL;
COMMIT;

-- ===== Paso 3: 20261226120000_business_owns_sales =====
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

ALTER TABLE "Sale" DROP CONSTRAINT "Sale_userId_fkey";
ALTER TABLE "SaleOperation" DROP CONSTRAINT "SaleOperation_userId_fkey";
ALTER TABLE "SaleReturn" DROP CONSTRAINT "SaleReturn_userId_fkey";
ALTER TABLE "customer_credit_entries" DROP CONSTRAINT "customer_credit_entries_ownerId_fkey";
ALTER TABLE "customer_opening_debts" DROP CONSTRAINT "customer_opening_debts_ownerId_fkey";
ALTER TABLE "customer_privacy_events" DROP CONSTRAINT "customer_privacy_events_ownerId_fkey";
ALTER TABLE "customer_receipts" DROP CONSTRAINT "customer_receipts_ownerId_fkey";
ALTER TABLE "customers" DROP CONSTRAINT "customers_ownerId_fkey";
ALTER TABLE "order_customer_operations" DROP CONSTRAINT "order_customer_operations_ownerId_fkey";
ALTER TABLE "receivable_due_date_changes" DROP CONSTRAINT "receivable_due_date_changes_ownerId_fkey";
ALTER TABLE "receivable_settings" DROP CONSTRAINT "receivable_settings_ownerId_fkey";
ALTER TABLE "sale_money_operations" DROP CONSTRAINT "sale_money_operations_ownerId_fkey";
ALTER TABLE "sale_payment_entries" DROP CONSTRAINT "sale_payment_entries_ownerId_fkey";
ALTER TABLE "warranty_claims" DROP CONSTRAINT "warranty_claims_ownerId_fkey";
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "Sale" VALIDATE CONSTRAINT "Sale_userId_fkey";
ALTER TABLE "SaleOperation" ADD CONSTRAINT "SaleOperation_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "SaleOperation" VALIDATE CONSTRAINT "SaleOperation_userId_fkey";
ALTER TABLE "SaleReturn" ADD CONSTRAINT "SaleReturn_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "SaleReturn" VALIDATE CONSTRAINT "SaleReturn_userId_fkey";
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "customer_credit_entries" VALIDATE CONSTRAINT "customer_credit_entries_ownerId_fkey";
ALTER TABLE "customer_opening_debts" ADD CONSTRAINT "customer_opening_debts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "customer_opening_debts" VALIDATE CONSTRAINT "customer_opening_debts_ownerId_fkey";
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "customer_privacy_events" VALIDATE CONSTRAINT "customer_privacy_events_ownerId_fkey";
ALTER TABLE "customer_receipts" ADD CONSTRAINT "customer_receipts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "customer_receipts" VALIDATE CONSTRAINT "customer_receipts_ownerId_fkey";
ALTER TABLE "customers" ADD CONSTRAINT "customers_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "customers" VALIDATE CONSTRAINT "customers_ownerId_fkey";
ALTER TABLE "order_customer_operations" ADD CONSTRAINT "order_customer_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "order_customer_operations" VALIDATE CONSTRAINT "order_customer_operations_ownerId_fkey";
ALTER TABLE "receivable_due_date_changes" ADD CONSTRAINT "receivable_due_date_changes_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "receivable_due_date_changes" VALIDATE CONSTRAINT "receivable_due_date_changes_ownerId_fkey";
ALTER TABLE "receivable_settings" ADD CONSTRAINT "receivable_settings_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "receivable_settings" VALIDATE CONSTRAINT "receivable_settings_ownerId_fkey";
ALTER TABLE "sale_money_operations" ADD CONSTRAINT "sale_money_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "sale_money_operations" VALIDATE CONSTRAINT "sale_money_operations_ownerId_fkey";
ALTER TABLE "sale_payment_entries" ADD CONSTRAINT "sale_payment_entries_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "sale_payment_entries" VALIDATE CONSTRAINT "sale_payment_entries_ownerId_fkey";
ALTER TABLE "warranty_claims" ADD CONSTRAINT "warranty_claims_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "warranty_claims" VALIDATE CONSTRAINT "warranty_claims_ownerId_fkey";
UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261226120000_business_owns_sales' AND rolled_back_at IS NULL;
COMMIT;

-- ===== Paso 2: 20261226110000_business_owns_inventory =====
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

ALTER TABLE "compatibility_events" DROP CONSTRAINT "compatibility_events_ownerId_fkey";
ALTER TABLE "compatibility_operations" DROP CONSTRAINT "compatibility_operations_ownerId_fkey";
ALTER TABLE "compatibility_sets" DROP CONSTRAINT "compatibility_sets_ownerId_fkey";
ALTER TABLE "device_brands" DROP CONSTRAINT "device_brands_ownerId_fkey";
ALTER TABLE "device_models" DROP CONSTRAINT "device_models_ownerId_fkey";
ALTER TABLE "inventory_batches" DROP CONSTRAINT "inventory_batches_userId_fkey";
ALTER TABLE "inventory_categories" DROP CONSTRAINT "inventory_categories_ownerId_fkey";
ALTER TABLE "inventory_items" DROP CONSTRAINT "inventory_items_userId_fkey";
ALTER TABLE "inventory_product_images" DROP CONSTRAINT "inventory_product_images_ownerId_fkey";
ALTER TABLE "inventory_products" DROP CONSTRAINT "inventory_products_ownerId_fkey";
ALTER TABLE "inventory_units" DROP CONSTRAINT "inventory_units_ownerId_fkey";
ALTER TABLE "inventory_workbooks" DROP CONSTRAINT "inventory_workbooks_userId_fkey";
ALTER TABLE "item_compatibilities" DROP CONSTRAINT "item_compatibilities_ownerId_fkey";
ALTER TABLE "compatibility_events" ADD CONSTRAINT "compatibility_events_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "compatibility_events" VALIDATE CONSTRAINT "compatibility_events_ownerId_fkey";
ALTER TABLE "compatibility_operations" ADD CONSTRAINT "compatibility_operations_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "compatibility_operations" VALIDATE CONSTRAINT "compatibility_operations_ownerId_fkey";
ALTER TABLE "compatibility_sets" ADD CONSTRAINT "compatibility_sets_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "compatibility_sets" VALIDATE CONSTRAINT "compatibility_sets_ownerId_fkey";
ALTER TABLE "device_brands" ADD CONSTRAINT "device_brands_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "device_brands" VALIDATE CONSTRAINT "device_brands_ownerId_fkey";
ALTER TABLE "device_models" ADD CONSTRAINT "device_models_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "device_models" VALIDATE CONSTRAINT "device_models_ownerId_fkey";
ALTER TABLE "inventory_batches" ADD CONSTRAINT "inventory_batches_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "inventory_batches" VALIDATE CONSTRAINT "inventory_batches_userId_fkey";
ALTER TABLE "inventory_categories" ADD CONSTRAINT "inventory_categories_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "inventory_categories" VALIDATE CONSTRAINT "inventory_categories_ownerId_fkey";
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
ALTER TABLE "inventory_items" VALIDATE CONSTRAINT "inventory_items_userId_fkey";
ALTER TABLE "inventory_product_images" ADD CONSTRAINT "inventory_product_images_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "inventory_product_images" VALIDATE CONSTRAINT "inventory_product_images_ownerId_fkey";
ALTER TABLE "inventory_products" ADD CONSTRAINT "inventory_products_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "inventory_products" VALIDATE CONSTRAINT "inventory_products_ownerId_fkey";
ALTER TABLE "inventory_units" ADD CONSTRAINT "inventory_units_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "inventory_units" VALIDATE CONSTRAINT "inventory_units_ownerId_fkey";
ALTER TABLE "inventory_workbooks" ADD CONSTRAINT "inventory_workbooks_userId_fkey" FOREIGN KEY ("userId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "inventory_workbooks" VALIDATE CONSTRAINT "inventory_workbooks_userId_fkey";
ALTER TABLE "item_compatibilities" ADD CONSTRAINT "item_compatibilities_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;
ALTER TABLE "item_compatibilities" VALIDATE CONSTRAINT "item_compatibilities_ownerId_fkey";
UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261226110000_business_owns_inventory' AND rolled_back_at IS NULL;
COMMIT;

-- ===== Paso 1: 20261226100000_businesses =====
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE users, businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;

DROP TRIGGER user_own_business ON users;
DROP TRIGGER user_closes_business ON users;
DROP TABLE business_members;
DROP TABLE businesses;
DROP FUNCTION user_own_business, business_guard, business_member_guard, business_keeps_owner;
DROP FUNCTION user_closes_business;
DROP TYPE "BusinessRole";
DROP TYPE "BusinessMemberStatus";
UPDATE _prisma_migrations SET rolled_back_at = now() WHERE migration_name = '20261226100000_businesses' AND rolled_back_at IS NULL;
COMMIT;
