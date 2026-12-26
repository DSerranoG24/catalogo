-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261229100000_release_returned_identity (F2c-8: el IMEI de un equipo devuelto al
-- proveedor se puede volver a registrar). Runbook: docs/despliegue-f2c-8.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra un IMEI, un serial ni datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. La regla de los equipos: con_f2c_5b = true y con_f2c_8 = false.
--   2. Equipos: informativo. «devueltos» son los que podrán volver a registrarse.
--   3. Identidades repetidas entre los equipos que ocupan la suya, y liberadas sin causa: 0 en las cuatro.
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, compró ni movió inventario entre medias.
--   5. Registro de Prisma: F2c-5b, F2c-7 y F4-8 con aplicada = true y revertida = false; ninguna fila de F2c-8.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas.
--
-- Esperado DESPUÉS de aplicar:
--   1 → con_f2c_8 = true.  2, 3 y 4 → lo mismo que antes.  5 → las cuatro con aplicada = true y revertida = false.

BEGIN TRANSACTION READ ONLY;

-- 1. La regla que reemplaza la migración.
SELECT pg_get_functiondef(p.oid) LIKE '%PURCHASE_VOIDED%' AS con_f2c_5b, pg_get_functiondef(p.oid) LIKE '%supplier_return_units%' AS con_f2c_8
  FROM pg_proc p WHERE p.pronamespace = current_schema()::regnamespace AND p.proname = 'inventory_unit_guard';

-- 2. Equipos, cuántos están devueltos al proveedor con una devolución vigente y cuántos ya liberaron su IMEI.
SELECT count(*) AS equipos,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM supplier_return_units ru JOIN supplier_return_lines l ON l.id = ru."lineId" JOIN supplier_returns r ON r.id = l."returnId"
                                       WHERE ru."unitId" = u.id AND r.status = 'REGISTERED')) AS devueltos,
       count(*) FILTER (WHERE u."identityReleasedAt" IS NOT NULL) AS liberados
  FROM inventory_units u;

-- 3. Identidades repetidas entre los equipos que ocupan la suya, y liberadas sin una compra anulada ni una devolución vigente (siempre 0).
SELECT (SELECT count(*) FROM (SELECT 1 FROM inventory_units WHERE "identityReleasedAt" IS NULL GROUP BY "ownerId", imei1 HAVING count(*) > 1) r) AS imei1_repetidos,
       (SELECT count(*) FROM (SELECT 1 FROM inventory_units WHERE "identityReleasedAt" IS NULL AND imei2 IS NOT NULL GROUP BY "ownerId", imei2 HAVING count(*) > 1) r) AS imei2_repetidos,
       (SELECT count(*) FROM (SELECT 1 FROM inventory_units WHERE "identityReleasedAt" IS NULL AND serial IS NOT NULL GROUP BY "ownerId", serial HAVING count(*) > 1) r) AS seriales_repetidos,
       (SELECT count(*) FROM inventory_units u WHERE u."identityReleasedAt" IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = u.id AND e.action = 'PURCHASE_VOIDED')
           AND NOT EXISTS (SELECT 1 FROM supplier_return_units ru JOIN supplier_return_lines l ON l.id = ru."lineId" JOIN supplier_returns r ON r.id = l."returnId"
                            WHERE ru."unitId" = u.id AND r.status = 'REGISTERED')) AS liberados_sin_causa;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM inventory_units) AS equipos, (SELECT count(*) FROM inventory_unit_events) AS eventos, (SELECT coalesce(sum(version), 0) FROM inventory_units) AS versiones,
       (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS disponibles, (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT count(*) FROM purchases) AS compras,
       (SELECT count(*) FROM supplier_returns) AS devoluciones, (SELECT coalesce(sum(value), 0) FROM supplier_returns) AS valor_devuelto,
       (SELECT coalesce(sum(value - amount), 0) FROM supplier_returns WHERE status = 'REGISTERED') AS no_reconocido,
       (SELECT coalesce(sum("lossTotal"), 0) FROM inventory_movements WHERE type = 'OUT' AND bucket <> 'AVAILABLE' AND origin = 'MANUAL') AS bajas_a_costo, (SELECT count(*) FROM "Sale") AS ventas;

-- 5. Registro de Prisma.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261223200000_release_voided_identity', '20261224100000_supplier_returns', '20261228100000_service_estimates', '20261229100000_release_returned_identity')
 ORDER BY started_at, migration_name;

-- 6. Transacciones abiertas hace más de un minuto.
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

ROLLBACK;
