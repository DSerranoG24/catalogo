-- Servicio técnico, F4-2b (docs/service-contract.md, 18; runbook docs/despliegue-f4-2b.md). Aditiva, una transacción.
--   service_order_events."changes" (jsonb, nula): los datos de la recepción que cambiaron, cada uno con su valor anterior y el nuevo.
--   Dos acciones del historial: INTAKE_EDITED (recepción corregida) y UNLOCK_DELETED (contraseña borrada: solo quién y cuándo).
--   Reemplaza un CHECK (solo admite valores nuevos) y dos funciones: service_order_event_guard y privacy_update_ok (con la columna nueva).
-- No copia, cambia ni borra ninguna fila. Requiere F4-1 (20261215100000_service_orders).
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "service_order_events" ADD COLUMN     "changes" JSONB;

-- ---- Reglas que Prisma no representa ----

-- Qué datos de la recepción cambian entre dos estados de una orden: { columna: { from, to } }; {} si ninguno.
CREATE FUNCTION service_intake_changes(o jsonb, n jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_object_agg(k, jsonb_build_object('from', o -> k, 'to', n -> k)), '{}'::jsonb)
    FROM unnest(ARRAY['deviceColor', 'deviceImei', 'deviceSerial', 'accessories', 'accessoriesNote', 'reportedFault', 'intakeNotes', 'intakeChecklist']) AS k
   WHERE (o -> k) IS DISTINCT FROM (n -> k) $$;
-- La forma de "changes": solo esas columnas, cada una con from y to.
CREATE FUNCTION service_intake_changes_ok(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) IS DISTINCT FROM 'object' THEN false ELSE v <> '{}'::jsonb AND NOT EXISTS (SELECT 1 FROM jsonb_each(v) AS e(k, val)
    WHERE e.k NOT IN ('deviceColor', 'deviceImei', 'deviceSerial', 'accessories', 'accessoriesNote', 'reportedFault', 'intakeNotes', 'intakeChecklist')
       OR CASE WHEN jsonb_typeof(e.val) = 'object' THEN NOT (e.val ? 'from' AND e.val ? 'to' AND (e.val - 'from' - 'to') = '{}'::jsonb) ELSE true END) END $$;

-- Cada evento que cambia la orden guarda su versión. Solo la corrección lleva "changes"; el borrado de la contraseña, ni motivo.
ALTER TABLE "service_order_events" DROP CONSTRAINT "service_order_events_valid_check";
ALTER TABLE "service_order_events" ADD CONSTRAINT "service_order_events_valid_check" CHECK (
  "action" IN ('STATUS', 'PRICE_LOWERED', 'UNLOCK_SAVED', 'UNLOCK_VIEWED', 'INTAKE_EDITED', 'UNLOCK_DELETED') AND length(btrim("operationId")) >= 1
  AND (("action" IN ('STATUS', 'PRICE_LOWERED', 'INTAKE_EDITED', 'UNLOCK_DELETED')) = ("orderVersion" IS NOT NULL))
  AND (("action" = 'STATUS') = ("statusVersion" IS NOT NULL)) AND (("action" = 'STATUS') = ("toStatus" IS NOT NULL))
  AND ("statusVersion" IS NULL OR "statusVersion" > 0) AND (("fromStatus" IS NULL) = (coalesce("statusVersion", 1) = 1))
  AND ("reason" IS NULL OR length(btrim("reason")) >= 1) AND ("toStatus" IS DISTINCT FROM 'CANCELLED' OR "reason" IS NOT NULL)
  AND (("action" = 'INTAKE_EDITED') = ("changes" IS NOT NULL)) AND ("changes" IS NULL OR service_intake_changes_ok("changes"))
  AND ("action" <> 'UNLOCK_DELETED' OR "reason" IS NULL));

-- Mismo cuerpo que en 20261215100000_service_orders, con las dos acciones nuevas. Los valores nuevos de una corrección son los que tiene la
-- orden; que los anteriores sean los que tenía lo comprueba service_order_intake_history, más abajo.
CREATE OR REPLACE FUNCTION service_order_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous "ServiceOrderStatus"; current_order RECORD; priced RECORD; intake jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'SERVICE_ORDER_HISTORY_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  SELECT "status", "version", "diagnosticPrice", "repairPrice" INTO current_order FROM service_orders WHERE "id" = NEW."orderId";
  IF NEW."action" = 'STATUS' THEN
    IF NEW."statusVersion" > 1 THEN
      SELECT "toStatus" INTO previous FROM service_order_events WHERE "orderId" = NEW."orderId" AND "statusVersion" = NEW."statusVersion" - 1;
      IF previous IS NULL OR previous IS DISTINCT FROM NEW."fromStatus" THEN RAISE EXCEPTION 'SERVICE_ORDER_HISTORY_GAP' USING ERRCODE = '23514'; END IF;
    ELSIF NEW."toStatus" <> 'RECEIVED' THEN
      RAISE EXCEPTION 'SERVICE_ORDER_TRANSITION' USING ERRCODE = '23514';
    END IF;
  ELSIF service_status_final(current_order."status") THEN
    RAISE EXCEPTION 'SERVICE_ORDER_FINAL' USING ERRCODE = '23514';
  ELSIF NEW."action" = 'PRICE_LOWERED' THEN
    SELECT "diagnosticPrice", "repairPrice" INTO priced FROM service_order_events
      WHERE "orderId" = NEW."orderId" AND "orderVersion" < current_order."version" AND "action" IN ('STATUS', 'PRICE_LOWERED') ORDER BY "orderVersion" DESC LIMIT 1;
    IF current_order."status" IN ('RECEIVED', 'DIAGNOSING', 'QUOTED')
       OR NOT (coalesce(current_order."repairPrice" < priced."repairPrice", false) OR coalesce(current_order."diagnosticPrice", 0) < coalesce(priced."diagnosticPrice", 0)) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_PRICE_NOT_LOWERED' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."action" = 'INTAKE_EDITED' THEN
    SELECT to_jsonb(s) INTO intake FROM service_orders s WHERE "id" = NEW."orderId";
    IF EXISTS (SELECT 1 FROM jsonb_each(NEW."changes") AS e(k, val) WHERE val -> 'to' IS DISTINCT FROM intake -> k OR val -> 'from' = val -> 'to') THEN
      RAISE EXCEPTION 'SERVICE_ORDER_INTAKE_CHANGES' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."action" IN ('STATUS', 'PRICE_LOWERED') THEN
    NEW."orderVersion" := current_order."version"; NEW."diagnosticPrice" := current_order."diagnosticPrice"; NEW."repairPrice" := current_order."repairPrice";
  ELSE
    NEW."orderVersion" := CASE WHEN NEW."action" IN ('INTAKE_EDITED', 'UNLOCK_DELETED') THEN current_order."version" END; NEW."diagnosticPrice" := NULL; NEW."repairPrice" := NULL;
  END IF;
  RETURN NEW;
END $$;

-- ---- Privacidad ----

-- "changes" de una persona anonimizada: quedan los nombres de los campos, sin ningún valor.
CREATE FUNCTION privacy_service_changes(v jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'object' THEN (SELECT jsonb_object_agg(k, '{"from": null, "to": null}'::jsonb) FROM jsonb_object_keys(v) AS k) END $$;

-- Mismo cuerpo que en 20261215100000_service_orders, con la columna "changes" de service_order_events.
CREATE OR REPLACE FUNCTION privacy_update_ok(tbl text, o jsonb, n jsonb) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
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
        customer := coalesce(privacy_sale_customer(o ->> 'saleId'), privacy_claim_customer(o ->> 'warrantyClaimId'), privacy_service_order_customer(o ->> 'serviceOrderId'));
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
    -- Servicio técnico (F4-1). IMEI and serial of the customer's device: NULL («Anonimizar cliente», owner's decision of 15/12/2026) or the
    -- anonymous code of S-3 derived from the order (closure). The copy of the seller and the printed terms are the business's: only the closure.
    WHEN 'service_orders' THEN
      anon := jsonb_build_object('customerNameSnapshot', privacy_name(), 'customerPhoneSnapshot', NULL, 'deviceImei', privacy_imei(rid, 1), 'deviceSerial', privacy_serial(rid),
        'unlockSecret', NULL, 'reportedFault', privacy_text(rid), 'intakeNotes', privacy_text(rid), 'accessoriesNote', privacy_text(rid), 'workDescription', privacy_text(rid),
        'approvalNote', privacy_text(rid), 'cancelReason', privacy_text(rid), 'warrantyNote', privacy_text(rid), 'outOfWarrantyReason', privacy_text(rid),
        'sellerNameSnapshot', NULL, 'sellerPhoneSnapshot', NULL, 'sellerAddressSnapshot', NULL, 'sellerNitSnapshot', NULL, 'termsSnapshot', NULL);
      IF (o ->> 'sellerNameSnapshot', o ->> 'sellerPhoneSnapshot', o ->> 'sellerAddressSnapshot', o ->> 'sellerNitSnapshot', o ->> 'termsSnapshot')
         IS NOT DISTINCT FROM (n ->> 'sellerNameSnapshot', n ->> 'sellerPhoneSnapshot', n ->> 'sellerAddressSnapshot', n ->> 'sellerNitSnapshot', n ->> 'termsSnapshot') THEN
        customer := privacy_service_order_customer(rid);
      END IF;
    WHEN 'service_order_events' THEN
      anon := jsonb_build_object('reason', privacy_text(rid), 'changes', privacy_service_changes(o -> 'changes'));
      customer := privacy_service_order_customer(o ->> 'orderId');
    WHEN 'service_order_notes' THEN
      anon := jsonb_build_object('body', privacy_text(rid));
      customer := privacy_service_order_customer(o ->> 'orderId');
    WHEN 'service_order_costs' THEN
      anon := jsonb_build_object('restockReason', privacy_text(rid), 'colleagueName', privacy_text(rid));
      -- The colleague is a third party, not the customer: only the closure reaches that name.
      IF (o -> 'colleagueName') IS NOT DISTINCT FROM (n -> 'colleagueName') THEN customer := privacy_service_order_customer(o ->> 'orderId'); END IF;
    ELSE RETURN false;
  END CASE;
  IF NOT privacy_changes_ok(o, n, anon) THEN RETURN false; END IF;
  RETURN privacy_scope_allows(owner, customer);
END $$;

-- ---- Al confirmar la transacción: nada de esto cambia sin su evento ----

-- Una corrección de la recepción tiene su evento, con la versión que dejó y exactamente los valores de antes y de después.
CREATE FUNCTION service_order_intake_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM service_order_events WHERE "orderId" = NEW."id" AND "orderVersion" = NEW."version" AND "action" = 'INTAKE_EDITED'
      AND "changes" = service_intake_changes(to_jsonb(OLD), to_jsonb(NEW))) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_INTAKE_HISTORY_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_intake_history AFTER UPDATE ON "service_orders" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (service_intake_changes(to_jsonb(OLD), to_jsonb(NEW)) <> '{}'::jsonb AND NOT privacy_update_ok('service_orders', to_jsonb(OLD), to_jsonb(NEW)))
  EXECUTE FUNCTION service_order_intake_history();

-- La contraseña borrada sin terminar la orden tiene su evento. Al cancelar, entregar o abandonar la borra la base con el cambio de estado.
CREATE FUNCTION service_order_unlock_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM service_order_events WHERE "orderId" = NEW."id" AND "orderVersion" = NEW."version" AND "action" = 'UNLOCK_DELETED') THEN
    RAISE EXCEPTION 'SERVICE_ORDER_UNLOCK_HISTORY_MISSING' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_order_unlock_history AFTER UPDATE ON "service_orders" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD."unlockSecret" IS NOT NULL AND NEW."unlockSecret" IS NULL AND NEW."status" = OLD."status" AND NOT privacy_update_ok('service_orders', to_jsonb(OLD), to_jsonb(NEW)))
  EXECUTE FUNCTION service_order_unlock_history();

COMMIT;
