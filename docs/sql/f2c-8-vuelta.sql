-- VUELTA ATRÁS de 20261229100000_release_returned_identity (F2c-8). Runbook: docs/despliegue-f2c-8.md, paso 7. No hace falta para publicar la API
-- anterior, que funciona con la migración aplicada. Deja inventory_unit_guard como en F2c-5b: el IMEI de un equipo devuelto al proveedor vuelve a
-- quedar ocupado. No cambia ninguna fila: los ya liberados siguen liberados. La fila de _prisma_migrations se quita solo si se va a repetir.
BEGIN;
SET LOCAL lock_timeout = '5s';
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
       AND EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = u."id" AND e."action" = 'PURCHASE_VOIDED');
  ELSE
    IF (NEW."id", NEW."ownerId", NEW."itemId", NEW."imei1", NEW."imei2", NEW."serial", NEW."createdAt")
        IS DISTINCT FROM (OLD."id", OLD."ownerId", OLD."itemId", OLD."imei1", OLD."imei2", OLD."serial", OLD."createdAt") THEN
      RAISE EXCEPTION 'INVENTORY_UNIT_IDENTITY' USING ERRCODE = '23514';
    END IF;
    IF NEW."identityReleasedAt" IS DISTINCT FROM OLD."identityReleasedAt" AND (OLD."identityReleasedAt" IS NOT NULL
        OR NOT EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = NEW."id" AND e."action" = 'PURCHASE_VOIDED')) THEN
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
