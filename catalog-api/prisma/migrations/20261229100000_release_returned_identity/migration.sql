-- IMEI de un equipo devuelto al proveedor, F2c-8 (docs/purchases-contract.md, 24; runbook docs/despliegue-f2c-8.md). Una transacción.
--   inventory_unit_guard: al entrar un equipo, libera también los devueltos al proveedor con ese IMEI o serial, igual que los de compras anuladas
--     (F2c-5b). Solo si la devolución sigue vigente: una revertida trajo el equipo de vuelta. Vale también para las devoluciones de antes.
-- Solo reemplaza una función. No crea tablas, columnas ni índices, y no copia, cambia ni borra ninguna fila.
-- Requiere F2c-5b (20261223200000_release_voided_identity) y F2c-7 (20261224100000_supplier_returns).
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';

-- Mismo cuerpo que en 20261223200000_release_voided_identity, con la segunda causa. Un equipo dado de baja por otra razón sigue ocupando su IMEI.
CREATE OR REPLACE FUNCTION inventory_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM inventory_items i JOIN inventory_products p ON p."id" = i."productId" AND p."ownerId" = i."userId"
                    WHERE i."id" = NEW."itemId" AND i."userId" = NEW."ownerId" AND p."kind" = 'UNIT') THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_KIND' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" <> 'AVAILABLE' THEN RAISE EXCEPTION 'INVENTORY_UNIT_INITIAL_STATUS' USING ERRCODE = '23514'; END IF;
    NEW."version" := 1;
    UPDATE inventory_units u SET "identityReleasedAt" = CURRENT_TIMESTAMP
     WHERE u."ownerId" = NEW."ownerId" AND u."identityReleasedAt" IS NULL AND u."status" = 'WRITTEN_OFF'
       AND (u."imei1" IN (NEW."imei1", NEW."imei2") OR u."imei2" IN (NEW."imei1", NEW."imei2") OR u."serial" = NEW."serial")
       AND (EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = u."id" AND e."action" = 'PURCHASE_VOIDED')
         OR EXISTS (SELECT 1 FROM supplier_return_units ru JOIN supplier_return_lines l ON l."id" = ru."lineId" JOIN supplier_returns r ON r."id" = l."returnId"
                     WHERE ru."unitId" = u."id" AND r."status" = 'REGISTERED'));
  ELSE
    IF (NEW."id", NEW."ownerId", NEW."itemId", NEW."imei1", NEW."imei2", NEW."serial", NEW."createdAt")
        IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."itemId", OLD."imei1", OLD."imei2", OLD."serial", OLD."createdAt") THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_IDENTITY' USING ERRCODE = '23514';
    END IF;
    IF NEW."identityReleasedAt" IS DISTINCT FROM OLD."identityReleasedAt" AND (OLD."identityReleasedAt" IS NOT NULL
        OR NOT (EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = NEW."id" AND e."action" = 'PURCHASE_VOIDED')
          OR EXISTS (SELECT 1 FROM supplier_return_units ru JOIN supplier_return_lines l ON l."id" = ru."lineId" JOIN supplier_returns r ON r."id" = l."returnId"
                      WHERE ru."unitId" = NEW."id" AND r."status" = 'REGISTERED'))) THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_IDENTITY' USING ERRCODE = '23514';
    END IF;
    NEW."version" := OLD."version" + CASE WHEN NEW."status" IS DISTINCT FROM OLD."status" THEN 1 ELSE 0 END;
  END IF;
  IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM inventory_units u WHERE u."ownerId" = NEW."ownerId" AND u."id" <> NEW."id" AND u."identityReleasedAt" IS NULL
      AND (u."imei1" IN (NEW."imei1", NEW."imei2") OR u."imei2" IN (NEW."imei1", NEW."imei2"))) THEN
    RAISE EXCEPTION 'INVENTORY_UNIT_IMEI_TAKEN' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
COMMIT;
