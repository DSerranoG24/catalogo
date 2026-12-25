-- F4-8: valor estimado de una orden de servicio, con su historial inmutable, y quién recoge el equipo.
-- Contrato: docs/service-contract.md, 24. Runbook: docs/despliegue-f4-8.md. Vuelta atrás: docs/sql/f4-8-vuelta.sql.
-- Solo agrega: una tabla nueva y una columna vacía. No cambia ni borra ninguna fila. privacy_update_ok gana la tabla y la columna.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar, como en A-1c: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE service_orders IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE businesses, business_members IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'F48_TABLAS_OCUPADAS';
END $$;

-- a) Quién recoge: se escribe al entregar. Vacío = entregada antes de F4-8 o por la API anterior.
ALTER TABLE service_orders ADD COLUMN "pickupName" varchar(160);
ALTER TABLE service_orders ADD CONSTRAINT service_orders_pickup_check CHECK ("pickupName" IS NULL OR (status = 'DELIVERED' AND btrim("pickupName") <> ''));

-- b) Cada valor estimado es una fila: la primera sin motivo y las demás con él. FINAL_APPROVED: al entregar por más de lo estimado, el dueño
--    confirmó que el cliente aprobó ese valor. Es solo informativo: no crea deuda ni venta.
CREATE TABLE service_order_estimates (
  id text NOT NULL,
  "ownerId" text NOT NULL,
  "orderId" text NOT NULL,
  position integer NOT NULL,
  kind varchar(20) NOT NULL,
  amount bigint NOT NULL,
  note varchar(300),
  reason varchar(300),
  "operationId" text NOT NULL,
  "actorId" text NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT service_order_estimates_pkey PRIMARY KEY (id),
  CONSTRAINT service_order_estimates_amount_check CHECK (amount > 0 AND (kind <> 'ESTIMATE' OR amount <= 1000000000000)),
  CONSTRAINT service_order_estimates_texts_check CHECK (btrim(note) <> '' AND length(btrim(reason)) >= 3),
  CONSTRAINT service_order_estimates_kind_check CHECK (CASE kind WHEN 'ESTIMATE' THEN (position = 1) = (reason IS NULL)
    WHEN 'FINAL_APPROVED' THEN position > 1 AND note IS NULL AND reason IS NULL ELSE false END),
  CONSTRAINT "service_order_estimates_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "service_order_estimates_orderId_ownerId_fkey" FOREIGN KEY ("orderId", "ownerId") REFERENCES service_orders(id, "ownerId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "service_order_estimates_actorId_fkey" FOREIGN KEY ("ownerId", "actorId") REFERENCES business_members("businessId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "service_order_estimates_orderId_position_key" ON service_order_estimates ("orderId", position);
CREATE INDEX "service_order_estimates_ownerId_idx" ON service_order_estimates ("ownerId");

CREATE FUNCTION service_order_estimate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ord RECORD; last RECORD; total integer;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'SERVICE_ESTIMATE_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  SELECT status, type INTO ord FROM service_orders WHERE id = NEW."orderId" AND "ownerId" = NEW."ownerId" FOR UPDATE;
  SELECT count(*) INTO total FROM service_order_estimates WHERE "orderId" = NEW."orderId";
  SELECT kind, amount, note INTO last FROM service_order_estimates WHERE "orderId" = NEW."orderId" ORDER BY position DESC LIMIT 1;
  IF NEW.position <> total + 1 THEN RAISE EXCEPTION 'SERVICE_ESTIMATE_POSITION' USING ERRCODE = '23514'; END IF;
  IF NEW.kind = 'ESTIMATE' THEN
    IF ord.type IS DISTINCT FROM 'REPAIR' OR service_status_final(ord.status) THEN RAISE EXCEPTION 'SERVICE_ESTIMATE_CLOSED' USING ERRCODE = '23514'; END IF;
    IF total > 0 AND (NEW.amount, NEW.note) IS NOT DISTINCT FROM (last.amount, last.note) THEN RAISE EXCEPTION 'SERVICE_ESTIMATE_UNCHANGED' USING ERRCODE = '23514'; END IF;
  -- La confirmación va en la misma transacción que entrega la orden, una sola vez y solo por un valor mayor.
  ELSIF ord.status IS DISTINCT FROM 'DELIVERED' OR last.kind IS DISTINCT FROM 'ESTIMATE' OR NEW.amount <= last.amount THEN
    RAISE EXCEPTION 'SERVICE_ESTIMATE_APPROVED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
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
        'pickupName', privacy_text(rid),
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
    -- F4-8: la nota y el motivo de un valor estimado.
    WHEN 'service_order_estimates' THEN
      anon := jsonb_build_object('note', privacy_text(rid), 'reason', privacy_text(rid));
      customer := privacy_service_order_customer(o ->> 'orderId');
    WHEN 'service_order_costs' THEN
      anon := jsonb_build_object('restockReason', privacy_text(rid), 'colleagueName', privacy_text(rid), 'discountReason', privacy_text(rid), 'colleagueNote', privacy_text(rid));
      -- The colleague is a third party, not the customer: only the closure reaches that name.
      IF (o -> 'colleagueName') IS NOT DISTINCT FROM (n -> 'colleagueName') THEN customer := privacy_service_order_customer(o ->> 'orderId'); END IF;
    -- Compras (F2c-1): the supplier's name copied in the purchase, the invoice and the notes; only the closure of the account.
    WHEN 'purchases' THEN
      anon := jsonb_build_object('supplierNameSnapshot', privacy_text(rid), 'invoiceReference', privacy_text(rid), 'note', privacy_text(rid),
        'paidMethodNote', privacy_text(rid), 'voidReason', privacy_text(rid));
    WHEN 'supplier_payments' THEN
      anon := jsonb_build_object('methodNote', privacy_text(rid), 'reference', privacy_text(rid), 'reason', privacy_text(rid));
    WHEN 'supplier_returns' THEN
      anon := jsonb_build_object('reason', privacy_text(rid), 'refundMethodNote', privacy_text(rid), 'refundReference', privacy_text(rid), 'reversalReason', privacy_text(rid));
    WHEN 'supplier_opening_debts' THEN
      anon := jsonb_build_object('note', privacy_text(rid), 'voidReason', privacy_text(rid));
    ELSE RETURN false;
  END CASE;
  IF NOT privacy_changes_ok(o, n, anon) THEN RETURN false; END IF;
  RETURN privacy_scope_allows(owner, customer);
END $$;
CREATE TRIGGER service_order_estimate_insert BEFORE INSERT ON service_order_estimates FOR EACH ROW EXECUTE FUNCTION service_order_estimate_guard();
CREATE TRIGGER service_order_estimate_update BEFORE UPDATE ON service_order_estimates FOR EACH ROW
  WHEN (NOT privacy_update_ok('service_order_estimates', to_jsonb(OLD), to_jsonb(NEW))) EXECUTE FUNCTION service_order_estimate_guard();
CREATE TRIGGER service_order_estimate_delete BEFORE DELETE ON service_order_estimates FOR EACH ROW EXECUTE FUNCTION service_order_estimate_guard();
CREATE TRIGGER service_order_estimate_no_truncate BEFORE TRUNCATE ON service_order_estimates FOR EACH STATEMENT EXECUTE FUNCTION service_order_estimate_guard();
COMMIT;
