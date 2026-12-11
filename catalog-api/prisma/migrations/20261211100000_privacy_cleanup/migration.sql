-- S-3 (docs/s-1-diagnostico.md, secciones 9 y 11): limpieza de privacidad al cerrar una cuenta y «Anonimizar cliente».
--
-- Mecanismo: una operación de privacidad fija, dentro de su transacción, SET LOCAL app.privacy_scope a
--   'account:<ownerId>'               (solo vale si users.closedAt no es nulo: el trabajo de cierre), o
--   'customer:<ownerId>:<customerId>' (solo vale para filas de ese cliente, y una vez que customers.anonymizedAt está fijado).
-- Los triggers de inmutabilidad no cambian de cuerpo: se recrean con una condición WHEN que los salta solo cuando
-- privacy_update_ok / privacy_delete_ok lo permiten. Esas funciones exigen, además del ámbito, que:
--   * en un UPDATE cambien solo las columnas personales de la lista de esa tabla, y solo a su valor anónimo (NULL,
--     «Cliente anónimo», 'ANON-<id corto>' o, en el IMEI, el código numérico de prueba derivado del id);
--   * en un DELETE la fila sea un recibo de idempotencia o un evento que cuelga de un recibo (ámbito de cuenta), o un recibo
--     antiguo (receiptFormat distinto de 2) de un recurso de ese cliente (ámbito de cliente).
-- Cualquier otro cambio (montos, fechas, estados, ids, versiones) sigue llegando al cuerpo original y se rechaza igual que antes.
-- Ninguna restricción UNIQUE ni CHECK cambia. Sin copia de datos: solo funciones, triggers, una columna nula y una tabla vacía.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- Esquema nuevo ----

ALTER TABLE "customers" ADD COLUMN "anonymizedAt" TIMESTAMP(3);

CREATE TABLE "customer_privacy_events" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_privacy_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "customer_privacy_events_customerId_key" ON "customer_privacy_events"("customerId");
CREATE INDEX "customer_privacy_events_ownerId_createdAt_idx" ON "customer_privacy_events"("ownerId", "createdAt");
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_customerId_ownerId_fkey" FOREIGN KEY ("customerId", "ownerId") REFERENCES "customers"("id", "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "customer_privacy_events" ADD CONSTRAINT "customer_privacy_events_valid_check" CHECK ("actorId" = "ownerId");

-- ---- Valores anónimos (deterministas por fila: repetir la limpieza escribe lo mismo) ----

CREATE FUNCTION privacy_name() RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'Cliente anónimo'::text $$;
CREATE FUNCTION privacy_text(id text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'ANON-' || left(id, 8) $$;
-- Serial: único por dueño (índice), cabe en '^[!-~]{1,64}$'.
CREATE FUNCTION privacy_serial(id text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT left('ANON-' || replace(id, '-', ''), 64) $$;
-- IMEI: el CHECK exige 14 a 16 dígitos, así que el código anónimo es numérico: '00' (identificador de organismo reservado a IMEI
-- de prueba, que ningún teléfono real lleva) y 14 dígitos: un número derivado del id de la unidad y de la ranura (1 o 2) más un
-- desplazamiento (sondeo lineal). El IMEI es único por dueño en cada ranura (índices) y entre ranuras (guarda de unidades): si el
-- código del desplazamiento 0 ya lo tiene otra unidad del dueño, se prueba el 1, el 2…, así que la limpieza nunca se atasca por un
-- choque. Un valor solo es anónimo para esa unidad y ranura si está a menos de 1.000.000 pasos de su número derivado.
CREATE FUNCTION privacy_imei_base(id text, slot integer) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT ('x' || substr(md5(id || ':' || slot), 1, 11))::bit(44)::bigint $$;
CREATE FUNCTION privacy_imei(id text, slot integer, probe integer DEFAULT 0) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT '00' || lpad(((privacy_imei_base(id, slot) + probe) % 100000000000000)::text, 14, '0') $$;
CREATE FUNCTION privacy_imei_ok(id text, slot integer, value text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(value ~ '^00[0-9]{14}$'
    AND ((substr(value, 3)::bigint - privacy_imei_base(id, slot) + 100000000000000) % 100000000000000) < 1000000, false) $$;
-- The anonymous IMEI of one slot of a unit: the current one if it already is, else the first code no other unit of the owner has in
-- either slot. Called once per row (one statement each), so it sees the codes given to the rows before it.
CREATE FUNCTION privacy_imei_free(owner text, unit text, slot integer, current text) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE probe integer := 0; candidate text;
BEGIN
  IF current IS NULL THEN RETURN NULL; END IF;
  IF privacy_imei_ok(unit, slot, current) THEN RETURN current; END IF;
  LOOP
    candidate := privacy_imei(unit, slot, probe);
    IF NOT EXISTS (SELECT 1 FROM inventory_units u WHERE u."ownerId" = owner AND u.id <> unit AND (u.imei1 = candidate OR u.imei2 = candidate)) THEN
      RETURN candidate;
    END IF;
    probe := probe + 1;
    -- 1.000.000 codes in a row taken would need as many units of one owner: it cannot happen by chance.
    IF probe >= 1000000 THEN RAISE EXCEPTION 'PRIVACY_IMEI_EXHAUSTED' USING ERRCODE = '23505'; END IF;
  END LOOP;
END $$;

-- ---- Ámbito de la operación de privacidad ----

CREATE FUNCTION privacy_scope() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.privacy_scope', true), '') $$;

CREATE FUNCTION privacy_scope_allows(owner text, customer text) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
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
END $$;

CREATE FUNCTION privacy_sale_customer(sale text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT "customerId" FROM "Sale" WHERE id = sale $$;
CREATE FUNCTION privacy_debt_customer(debt text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT "customerId" FROM customer_opening_debts WHERE id = debt $$;
CREATE FUNCTION privacy_claim_customer(claim text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT s."customerId" FROM warranty_claims c JOIN "Sale" s ON s.id = c."saleId" WHERE c.id = claim $$;
-- The customer a money receipt is about: its resourceId is a customer, a sale, an opening debt or an abono of the owner.
CREATE FUNCTION privacy_resource_customer(owner text, resource text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT id FROM customers WHERE id = resource AND "ownerId" = owner),
    (SELECT "customerId" FROM "Sale" WHERE id = resource AND "userId" = owner),
    (SELECT "customerId" FROM customer_opening_debts WHERE id = resource AND "ownerId" = owner),
    (SELECT "customerId" FROM customer_receipts WHERE id = resource AND "ownerId" = owner)) $$;

-- Only the listed columns change, and each one only to NULL or to its anonymous value.
CREATE FUNCTION privacy_changes_ok(o jsonb, n jsonb, allowed jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE keys text[] := ARRAY(SELECT jsonb_object_keys(allowed)); k text;
BEGIN
  IF (o - keys) IS DISTINCT FROM (n - keys) THEN RETURN false; END IF;
  FOREACH k IN ARRAY keys LOOP
    IF (n -> k) IS DISTINCT FROM (o -> k) AND (n -> k) <> 'null'::jsonb AND (n -> k) IS DISTINCT FROM (allowed -> k) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;

-- The personal columns of each table, their anonymous value, and the owner and customer of the row. A table missing here never
-- gets an exception. New tables with personal data must be added (Agents.md).
CREATE FUNCTION privacy_update_ok(tbl text, o jsonb, n jsonb) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE rid text := o ->> 'id'; anon jsonb; owner text := o ->> 'ownerId'; customer text;
BEGIN
  IF privacy_scope() = '' THEN RETURN false; END IF;
  CASE tbl
    WHEN 'sale_payment_entries' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid), 'reason', privacy_text(rid));
      customer := coalesce(privacy_sale_customer(o ->> 'saleId'), privacy_debt_customer(o ->> 'openingDebtId'));
    WHEN 'customer_credit_entries' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid), 'reason', privacy_text(rid));
      customer := o ->> 'customerId';
    WHEN 'customer_receipts' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid));
      customer := o ->> 'customerId';
    WHEN 'receivable_due_date_changes' THEN
      anon := jsonb_build_object('reason', privacy_text(rid));
      customer := coalesce(privacy_sale_customer(o ->> 'saleId'), privacy_debt_customer(o ->> 'openingDebtId'));
    WHEN 'customer_opening_debts' THEN
      anon := jsonb_build_object('note', privacy_text(rid), 'voidReason', privacy_text(rid));
      customer := o ->> 'customerId';
    WHEN 'warranty_claims' THEN
      anon := jsonb_build_object('customerReason', privacy_text(rid), 'outOfWarrantyReason', privacy_text(rid), 'resolutionReason', privacy_text(rid));
      customer := privacy_sale_customer(o ->> 'saleId');
    WHEN 'warranty_claim_events' THEN
      anon := jsonb_build_object('reason', privacy_text(rid));
      customer := privacy_claim_customer(o ->> 'claimId');
    WHEN 'inventory_unit_events' THEN
      anon := jsonb_build_object('reason', privacy_text(rid));
      customer := privacy_sale_customer(o ->> 'saleId');
    WHEN 'inventory_movements' THEN
      anon := jsonb_build_object('reason', privacy_text(rid), 'supplierName', privacy_text(rid), 'supplierNote', privacy_text(rid));
      owner := (SELECT "userId" FROM inventory_items WHERE inventory_items.id = o ->> 'itemId');
      -- A customer only reaches the reason of a movement of its own sale or warranty exchange (the supplier is never of a customer).
      IF (o -> 'supplierName') IS NOT DISTINCT FROM (n -> 'supplierName') AND (o -> 'supplierNote') IS NOT DISTINCT FROM (n -> 'supplierNote') THEN
        customer := coalesce(privacy_sale_customer(o ->> 'saleId'), privacy_claim_customer(o ->> 'warrantyClaimId'));
      END IF;
    -- IMEI and serial: only the closure of the account. «Anonimizar cliente» keeps them (owner's decision of 10/12/2026, docs/s-1-diagnostico.md 11.4).
    WHEN 'inventory_units' THEN
      -- The new IMEI is accepted when it is an anonymous code of this unit and slot (any probe); otherwise the comparison fails.
      anon := jsonb_build_object('imei1', CASE WHEN privacy_imei_ok(rid, 1, n ->> 'imei1') THEN n -> 'imei1' ELSE to_jsonb(privacy_imei(rid, 1)) END,
        'imei2', CASE WHEN privacy_imei_ok(rid, 2, n ->> 'imei2') THEN n -> 'imei2' ELSE to_jsonb(privacy_imei(rid, 2)) END,
        'serial', privacy_serial(rid), 'note', privacy_text(rid));
    WHEN 'sale_line_units' THEN
      anon := jsonb_build_object('imei1', CASE WHEN privacy_imei_ok(o ->> 'unitId', 1, n ->> 'imei1') THEN n -> 'imei1' ELSE to_jsonb(privacy_imei(o ->> 'unitId', 1)) END,
        'imei2', CASE WHEN privacy_imei_ok(o ->> 'unitId', 2, n ->> 'imei2') THEN n -> 'imei2' ELSE to_jsonb(privacy_imei(o ->> 'unitId', 2)) END,
        'serial', privacy_serial(o ->> 'unitId'));
    WHEN 'expenses' THEN
      -- With the supplier and the payment, the owner's own text (description, reasons to skip or void): only the closure reaches them.
      anon := jsonb_build_object('supplierName', privacy_text(rid), 'paymentReference', privacy_text(rid), 'paymentMethodNote', privacy_text(rid),
        'description', privacy_text(rid), 'skipReason', privacy_text(rid), 'voidReason', privacy_text(rid));
    WHEN 'scheduled_expense_payments' THEN
      anon := jsonb_build_object('supplierName', privacy_text(rid), 'paymentMethodNote', privacy_text(rid), 'description', privacy_text(rid), 'cancelReason', privacy_text(rid));
    ELSE RETURN false;
  END CASE;
  IF NOT privacy_changes_ok(o, n, anon) THEN RETURN false; END IF;
  RETURN privacy_scope_allows(owner, customer);
END $$;

-- Receipts (and the events that hang from them) may go: all of a closed account; of one customer, only the old receipts
-- (before S-2, receiptFormat <> 2) of its own resources.
CREATE FUNCTION privacy_delete_ok(tbl text, o jsonb) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE owner text := o ->> 'ownerId'; customer text; legacy boolean;
BEGIN
  IF privacy_scope() = '' THEN RETURN false; END IF;
  IF tbl NOT IN ('sale_money_operations', 'expense_operations', 'expense_events', 'compatibility_operations', 'compatibility_events') THEN RETURN false; END IF;
  IF privacy_scope_allows(owner, NULL) THEN RETURN true; END IF;
  legacy := (o -> 'responseSnapshot' ->> 'receiptFormat') IS DISTINCT FROM '2';
  IF tbl = 'sale_money_operations' THEN customer := privacy_resource_customer(owner, o ->> 'resourceId');
  ELSIF tbl = 'compatibility_operations' AND o ->> 'resourceKind' LIKE 'WARRANTY_CLAIM%' THEN customer := privacy_claim_customer(o ->> 'resourceId');
  END IF;
  RETURN customer IS NOT NULL AND legacy AND privacy_scope_allows(owner, customer);
END $$;

-- ---- Triggers de inmutabilidad: mismo cuerpo, ahora con la excepción de privacidad ----
-- Un trigger de DELETE no puede nombrar NEW en su WHEN, ni uno de INSERT a OLD: cada uno se separa por operación. El de UPDATE
-- conserva el nombre original.

-- Cartera (solo inserción).
DROP TRIGGER "sale_payment_entries_append_only" ON "sale_payment_entries";
CREATE TRIGGER "sale_payment_entries_append_only" BEFORE UPDATE ON "sale_payment_entries" FOR EACH ROW
  WHEN (NOT privacy_update_ok('sale_payment_entries', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER "sale_payment_entries_append_only_delete" BEFORE DELETE ON "sale_payment_entries" FOR EACH ROW EXECUTE FUNCTION money_append_only_guard();

DROP TRIGGER "customer_credit_entries_append_only" ON "customer_credit_entries";
CREATE TRIGGER "customer_credit_entries_append_only" BEFORE UPDATE ON "customer_credit_entries" FOR EACH ROW
  WHEN (NOT privacy_update_ok('customer_credit_entries', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER "customer_credit_entries_append_only_delete" BEFORE DELETE ON "customer_credit_entries" FOR EACH ROW EXECUTE FUNCTION money_append_only_guard();

DROP TRIGGER "customer_receipts_append_only" ON "customer_receipts";
CREATE TRIGGER "customer_receipts_append_only" BEFORE UPDATE ON "customer_receipts" FOR EACH ROW
  WHEN (NOT privacy_update_ok('customer_receipts', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER "customer_receipts_append_only_delete" BEFORE DELETE ON "customer_receipts" FOR EACH ROW EXECUTE FUNCTION money_append_only_guard();

DROP TRIGGER "receivable_due_date_changes_append_only" ON "receivable_due_date_changes";
CREATE TRIGGER "receivable_due_date_changes_append_only" BEFORE UPDATE ON "receivable_due_date_changes" FOR EACH ROW
  WHEN (NOT privacy_update_ok('receivable_due_date_changes', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER "receivable_due_date_changes_append_only_delete" BEFORE DELETE ON "receivable_due_date_changes" FOR EACH ROW EXECUTE FUNCTION money_append_only_guard();

DROP TRIGGER "sale_money_operations_append_only" ON "sale_money_operations";
CREATE TRIGGER "sale_money_operations_append_only" BEFORE UPDATE ON "sale_money_operations" FOR EACH ROW EXECUTE FUNCTION money_append_only_guard();
CREATE TRIGGER "sale_money_operations_append_only_delete" BEFORE DELETE ON "sale_money_operations" FOR EACH ROW
  WHEN (NOT privacy_delete_ok('sale_money_operations', to_jsonb(OLD))) EXECUTE FUNCTION money_append_only_guard();

DROP TRIGGER "customer_opening_debt_guard" ON "customer_opening_debts";
CREATE TRIGGER "customer_opening_debt_guard" BEFORE UPDATE ON "customer_opening_debts" FOR EACH ROW
  WHEN (NOT privacy_update_ok('customer_opening_debts', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION customer_opening_debt_guard();
CREATE TRIGGER "customer_opening_debt_guard_delete" BEFORE DELETE ON "customer_opening_debts" FOR EACH ROW EXECUTE FUNCTION customer_opening_debt_guard();

-- Garantías.
DROP TRIGGER "warranty_claim_guard" ON "warranty_claims";
CREATE TRIGGER "warranty_claim_guard_insert" BEFORE INSERT ON "warranty_claims" FOR EACH ROW EXECUTE FUNCTION warranty_claim_guard();
CREATE TRIGGER "warranty_claim_guard" BEFORE UPDATE ON "warranty_claims" FOR EACH ROW
  WHEN (NOT privacy_update_ok('warranty_claims', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION warranty_claim_guard();
CREATE TRIGGER "warranty_claim_guard_delete" BEFORE DELETE ON "warranty_claims" FOR EACH ROW EXECUTE FUNCTION warranty_claim_guard();

DROP TRIGGER "warranty_claim_event_guard" ON "warranty_claim_events";
CREATE TRIGGER "warranty_claim_event_guard_insert" BEFORE INSERT ON "warranty_claim_events" FOR EACH ROW EXECUTE FUNCTION warranty_claim_event_guard();
CREATE TRIGGER "warranty_claim_event_guard" BEFORE UPDATE ON "warranty_claim_events" FOR EACH ROW
  WHEN (NOT privacy_update_ok('warranty_claim_events', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION warranty_claim_event_guard();
CREATE TRIGGER "warranty_claim_event_guard_delete" BEFORE DELETE ON "warranty_claim_events" FOR EACH ROW EXECUTE FUNCTION warranty_claim_event_guard();

-- Unidades con IMEI.
DROP TRIGGER "inventory_unit_guard" ON "inventory_units";
CREATE TRIGGER "inventory_unit_guard_insert" BEFORE INSERT ON "inventory_units" FOR EACH ROW EXECUTE FUNCTION inventory_unit_guard();
CREATE TRIGGER "inventory_unit_guard" BEFORE UPDATE ON "inventory_units" FOR EACH ROW
  WHEN (NOT privacy_update_ok('inventory_units', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION inventory_unit_guard();

DROP TRIGGER "inventory_unit_event_guard" ON "inventory_unit_events";
CREATE TRIGGER "inventory_unit_event_guard_insert" BEFORE INSERT ON "inventory_unit_events" FOR EACH ROW EXECUTE FUNCTION inventory_unit_event_guard();
CREATE TRIGGER "inventory_unit_event_guard" BEFORE UPDATE ON "inventory_unit_events" FOR EACH ROW
  WHEN (NOT privacy_update_ok('inventory_unit_events', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION inventory_unit_event_guard();
CREATE TRIGGER "inventory_unit_event_guard_delete" BEFORE DELETE ON "inventory_unit_events" FOR EACH ROW EXECUTE FUNCTION inventory_unit_event_guard();

DROP TRIGGER "sale_line_unit_guard" ON "sale_line_units";
CREATE TRIGGER "sale_line_unit_guard_insert" BEFORE INSERT ON "sale_line_units" FOR EACH ROW EXECUTE FUNCTION sale_line_unit_guard();
CREATE TRIGGER "sale_line_unit_guard" BEFORE UPDATE ON "sale_line_units" FOR EACH ROW
  WHEN (NOT privacy_update_ok('sale_line_units', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION sale_line_unit_guard();
CREATE TRIGGER "sale_line_unit_guard_delete" BEFORE DELETE ON "sale_line_units" FOR EACH ROW EXECUTE FUNCTION sale_line_unit_guard();

DROP TRIGGER "inventory_immutable_movement" ON "inventory_movements";
CREATE TRIGGER "inventory_immutable_movement" BEFORE UPDATE ON "inventory_movements" FOR EACH ROW
  WHEN (NOT privacy_update_ok('inventory_movements', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION inventory_immutable_movement();
CREATE TRIGGER "inventory_immutable_movement_delete" BEFORE DELETE ON "inventory_movements" FOR EACH ROW EXECUTE FUNCTION inventory_immutable_movement();

-- Gastos.
DROP TRIGGER "expenses_transition_guard" ON "expenses";
CREATE TRIGGER "expenses_transition_guard" BEFORE UPDATE ON "expenses" FOR EACH ROW
  WHEN (NOT privacy_update_ok('expenses', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION expense_transition_guard();
CREATE TRIGGER "expenses_transition_guard_delete" BEFORE DELETE ON "expenses" FOR EACH ROW EXECUTE FUNCTION expense_transition_guard();

DROP TRIGGER "scheduled_expense_payments_transition_guard" ON "scheduled_expense_payments";
CREATE TRIGGER "scheduled_expense_payments_transition_guard" BEFORE UPDATE ON "scheduled_expense_payments" FOR EACH ROW
  WHEN (NOT privacy_update_ok('scheduled_expense_payments', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION scheduled_payment_transition_guard();

DROP TRIGGER "expense_operations_immutable" ON "expense_operations";
CREATE TRIGGER "expense_operations_immutable" BEFORE UPDATE ON "expense_operations" FOR EACH ROW EXECUTE FUNCTION expense_history_immutable();
CREATE TRIGGER "expense_operations_immutable_delete" BEFORE DELETE ON "expense_operations" FOR EACH ROW
  WHEN (NOT privacy_delete_ok('expense_operations', to_jsonb(OLD))) EXECUTE FUNCTION expense_history_immutable();

DROP TRIGGER "expense_events_immutable" ON "expense_events";
CREATE TRIGGER "expense_events_immutable" BEFORE UPDATE ON "expense_events" FOR EACH ROW EXECUTE FUNCTION expense_history_immutable();
CREATE TRIGGER "expense_events_immutable_delete" BEFORE DELETE ON "expense_events" FOR EACH ROW
  WHEN (NOT privacy_delete_ok('expense_events', to_jsonb(OLD))) EXECUTE FUNCTION expense_history_immutable();

-- Compatibilidades, Garantías e Inventario (sus recibos viven en compatibility_operations).
DROP TRIGGER "compatibility_receipt_immutable" ON "compatibility_operations";
CREATE TRIGGER "compatibility_receipt_immutable" BEFORE UPDATE ON "compatibility_operations" FOR EACH ROW EXECUTE FUNCTION compatibility_immutable_history();
CREATE TRIGGER "compatibility_receipt_immutable_delete" BEFORE DELETE ON "compatibility_operations" FOR EACH ROW
  WHEN (NOT privacy_delete_ok('compatibility_operations', to_jsonb(OLD))) EXECUTE FUNCTION compatibility_immutable_history();

DROP TRIGGER "compatibility_event_immutable" ON "compatibility_events";
CREATE TRIGGER "compatibility_event_immutable" BEFORE UPDATE ON "compatibility_events" FOR EACH ROW EXECUTE FUNCTION compatibility_immutable_history();
CREATE TRIGGER "compatibility_event_immutable_delete" BEFORE DELETE ON "compatibility_events" FOR EACH ROW
  WHEN (NOT privacy_delete_ok('compatibility_events', to_jsonb(OLD))) EXECUTE FUNCTION compatibility_immutable_history();

-- ---- Clientes ----
-- Anonimizar fija anonymizedAt una sola vez, dentro de la operación de privacidad y con los datos ya anónimos. Después la fila no
-- cambia más (no se edita, no se reactiva, no vuelve atrás) ni se borra.
CREATE FUNCTION customer_privacy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
END $$;
CREATE TRIGGER "customer_privacy_guard" BEFORE INSERT OR UPDATE OR DELETE ON "customers" FOR EACH ROW EXECUTE FUNCTION customer_privacy_guard();

-- The copies of an anonymized customer in its sales only go to anonymous values (they never come back).
CREATE FUNCTION sale_customer_privacy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM customers WHERE id = OLD."customerId" AND "anonymizedAt" IS NOT NULL)
     AND ((NEW."customerName" IS NOT NULL AND NEW."customerName" <> privacy_name())
       OR (NEW."customerNameSnapshot" IS NOT NULL AND NEW."customerNameSnapshot" <> privacy_name())
       OR NEW."customerPhone" IS NOT NULL OR NEW."customerPhoneSnapshot" IS NOT NULL OR NEW."customerEmailSnapshot" IS NOT NULL) THEN
    RAISE EXCEPTION 'CUSTOMER_ANONYMIZED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "sale_customer_privacy_guard" BEFORE UPDATE OF "customerName", "customerPhone", "customerNameSnapshot", "customerPhoneSnapshot", "customerEmailSnapshot" ON "Sale"
  FOR EACH ROW WHEN (OLD."customerId" IS NOT NULL) EXECUTE FUNCTION sale_customer_privacy_guard();

-- The record of an anonymization (ids and date, no personal data) never changes.
CREATE FUNCTION customer_privacy_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'CUSTOMER_PRIVACY_EVENT_IMMUTABLE' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER "customer_privacy_event_guard" BEFORE UPDATE OR DELETE ON "customer_privacy_events" FOR EACH ROW EXECUTE FUNCTION customer_privacy_event_guard();
CREATE TRIGGER "customer_privacy_event_no_truncate" BEFORE TRUNCATE ON "customer_privacy_events" FOR EACH STATEMENT EXECUTE FUNCTION customer_privacy_event_guard();

COMMIT;
