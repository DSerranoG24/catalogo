-- IMEI de una compra anulada, F2c-5b (docs/purchases-contract.md, 21; runbook docs/despliegue-f2c-5b.md). Una transacción.
--   inventory_units: "identityReleasedAt", nula: cuándo dejó de ocupar su IMEI y su serial. Solo la tiene un equipo cuya compra se anuló y cuyo
--     IMEI o serial se volvió a registrar. Conserva su IMEI, su serial y sus eventos.
--   Los tres índices únicos (IMEI 1, IMEI 2 y serial por dueño) pasan a ser parciales, solo entre los equipos que ocupan su identidad; los
--     acompañan tres índices normales, porque uno parcial no sirve para buscar por IMEI entre todos los equipos.
--   inventory_unit_guard: al entrar un equipo, libera los de compras anuladas con ese IMEI o serial. Vale también para las compras anuladas
--     antes de esta migración, así que no hace falta tocar sus filas aquí.
-- No copia, cambia ni borra ninguna fila. Requiere F2c-1 (20261222100000_purchases), por la acción PURCHASE_VOIDED.
BEGIN;
-- Falla pronto en lugar de hacer cola detrás de una transacción larga.
SET LOCAL lock_timeout = '5s';
-- AlterTable
ALTER TABLE "inventory_units" ADD COLUMN     "identityReleasedAt" TIMESTAMP(3);
ALTER TABLE "inventory_units" ADD CONSTRAINT "inventory_units_identity_released_check" CHECK ("identityReleasedAt" IS NULL OR "status" = 'WRITTEN_OFF');

-- CreateIndex
CREATE INDEX "inventory_units_ownerId_imei1_idx" ON "inventory_units"("ownerId", "imei1");
CREATE INDEX "inventory_units_ownerId_imei2_idx" ON "inventory_units"("ownerId", "imei2");
CREATE INDEX "inventory_units_ownerId_serial_idx" ON "inventory_units"("ownerId", "serial");
CREATE UNIQUE INDEX "inventory_units_live_imei1_key" ON "inventory_units"("ownerId", "imei1") WHERE "identityReleasedAt" IS NULL;
CREATE UNIQUE INDEX "inventory_units_live_imei2_key" ON "inventory_units"("ownerId", "imei2") WHERE "identityReleasedAt" IS NULL;
CREATE UNIQUE INDEX "inventory_units_live_serial_key" ON "inventory_units"("ownerId", "serial") WHERE "identityReleasedAt" IS NULL;
-- DropIndex
DROP INDEX "inventory_units_ownerId_imei1_key";
DROP INDEX "inventory_units_ownerId_imei2_key";
DROP INDEX "inventory_units_ownerId_serial_key";

-- Mismo cuerpo que en 20261203100000_inventory_units, con la identidad liberada: se pone una sola vez, en un equipo dado de baja por anular su
-- compra, y no se quita. Un equipo dado de baja por otra causa sigue ocupando su IMEI.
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
