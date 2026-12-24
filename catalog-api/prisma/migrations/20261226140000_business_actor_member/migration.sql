-- A-1a, paso 5 de 5: el autor de cada cambio es un miembro del negocio, y las reglas de cierre miran el negocio.
-- Contrato: docs/business-contract.md, 13. Runbook: docs/despliegue-a-1a.md. No cambia ni borra ninguna fila existente. Vuelta atrás: docs/sql/a-1a-vuelta.sql.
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

-- La FK nueva hereda el nombre de la antigua.
ALTER TABLE "compatibility_events" RENAME CONSTRAINT "compatibility_events_actorId_member_fkey" TO "compatibility_events_actorId_fkey";
ALTER TABLE "compatibility_sets" RENAME CONSTRAINT "compatibility_sets_createdById_member_fkey" TO "compatibility_sets_createdById_fkey";
ALTER TABLE "compatibility_sets" RENAME CONSTRAINT "compatibility_sets_updatedById_member_fkey" TO "compatibility_sets_updatedById_fkey";
ALTER TABLE "customer_privacy_events" RENAME CONSTRAINT "customer_privacy_events_actorId_member_fkey" TO "customer_privacy_events_actorId_fkey";
ALTER TABLE "device_brands" RENAME CONSTRAINT "device_brands_createdById_member_fkey" TO "device_brands_createdById_fkey";
ALTER TABLE "device_brands" RENAME CONSTRAINT "device_brands_updatedById_member_fkey" TO "device_brands_updatedById_fkey";
ALTER TABLE "device_models" RENAME CONSTRAINT "device_models_createdById_member_fkey" TO "device_models_createdById_fkey";
ALTER TABLE "device_models" RENAME CONSTRAINT "device_models_updatedById_member_fkey" TO "device_models_updatedById_fkey";
ALTER TABLE "inventory_unit_events" RENAME CONSTRAINT "inventory_unit_events_actorId_member_fkey" TO "inventory_unit_events_actorId_fkey";
ALTER TABLE "item_compatibilities" RENAME CONSTRAINT "item_compatibilities_createdById_member_fkey" TO "item_compatibilities_createdById_fkey";
ALTER TABLE "item_compatibilities" RENAME CONSTRAINT "item_compatibilities_updatedById_member_fkey" TO "item_compatibilities_updatedById_fkey";
ALTER TABLE "item_compatibilities" RENAME CONSTRAINT "item_compatibilities_verifiedById_member_fkey" TO "item_compatibilities_verifiedById_fkey";
ALTER TABLE "purchases" RENAME CONSTRAINT "purchases_actorUserId_member_fkey" TO "purchases_actorUserId_fkey";
ALTER TABLE "service_order_costs" RENAME CONSTRAINT "service_order_costs_createdById_member_fkey" TO "service_order_costs_createdById_fkey";
ALTER TABLE "service_order_events" RENAME CONSTRAINT "service_order_events_actorId_member_fkey" TO "service_order_events_actorId_fkey";
ALTER TABLE "service_order_notes" RENAME CONSTRAINT "service_order_notes_authorId_member_fkey" TO "service_order_notes_authorId_fkey";
ALTER TABLE "service_order_photos" RENAME CONSTRAINT "service_order_photos_createdById_member_fkey" TO "service_order_photos_createdById_fkey";
ALTER TABLE "service_orders" RENAME CONSTRAINT "service_orders_createdById_member_fkey" TO "service_orders_createdById_fkey";
ALTER TABLE "supplier_returns" RENAME CONSTRAINT "supplier_returns_actorUserId_member_fkey" TO "supplier_returns_actorUserId_fkey";
ALTER TABLE "warranty_claim_events" RENAME CONSTRAINT "warranty_claim_events_actorId_member_fkey" TO "warranty_claim_events_actorId_fkey";
ALTER TABLE "warranty_claims" RENAME CONSTRAINT "warranty_claims_openedById_member_fkey" TO "warranty_claims_openedById_fkey";
ALTER TABLE "warranty_claims" RENAME CONSTRAINT "warranty_claims_resolvedById_member_fkey" TO "warranty_claims_resolvedById_fkey";
ALTER TABLE "inventory_items" RENAME CONSTRAINT "inventory_items_archivedById_member_fkey" TO "inventory_items_archivedById_fkey";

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
  -- These locks also prevent creation of a new catalog during closure. Order: users, then businesses (closure takes them in the same order).
  -- An additional business has an id of its own and no row in users.
  PERFORM id FROM users WHERE id = owner_id FOR SHARE;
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
