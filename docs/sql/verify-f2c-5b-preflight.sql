-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261223200000_release_voided_identity (F2c-5b: el IMEI de una compra anulada
-- se puede volver a registrar). Runbook: docs/despliegue-f2c-5b.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra un IMEI, un serial ni datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F2c-5b: 0 filas.
--   2. Índices únicos de hoy: 3 filas.
--   3. Equipos: informativo (los índices nuevos los recorren todos).
--   4. Identidades repetidas en una misma cuenta: 0 en las tres.
--   5. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, compró ni movió inventario entre medias.
--   6. Registro de Prisma: F2c-1 y F2c-2b con aplicada = true y revertida = false; ninguna fila de F2c-5b.
--   7. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por el bloqueo.
--   8. No la ejecutes antes de migrar: la columna todavía no existe y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 8 filas: 1 columna, 1 regla y 6 índices.  2 → 0 filas.  3, 4 y 5 → lo mismo que antes.  6 → las tres con aplicada = true y
--   revertida = false.  8 → 0 en las dos cuentas hasta publicar el código.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, column_name::text AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'inventory_units' AND column_name = 'identityReleasedAt'
UNION ALL SELECT 'regla', conname::text FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname = 'inventory_units_identity_released_check'
UNION ALL SELECT 'indice', indexname::text FROM pg_indexes
 WHERE schemaname = current_schema() AND indexname IN ('inventory_units_ownerId_imei1_idx', 'inventory_units_ownerId_imei2_idx', 'inventory_units_ownerId_serial_idx',
   'inventory_units_live_imei1_key', 'inventory_units_live_imei2_key', 'inventory_units_live_serial_key')
 ORDER BY 1, 2;

-- 2. Índices únicos que se sustituyen (antes: 3 filas; después: 0).
SELECT indexname::text AS indice FROM pg_indexes
 WHERE schemaname = current_schema() AND indexname IN ('inventory_units_ownerId_imei1_key', 'inventory_units_ownerId_imei2_key', 'inventory_units_ownerId_serial_key')
 ORDER BY 1;

-- 3. Equipos que recorren los índices nuevos, y cuántos son de una compra anulada.
SELECT count(*) AS equipos, count(*) FILTER (WHERE u.status = 'WRITTEN_OFF') AS dados_de_baja,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = u.id AND e.action = 'PURCHASE_VOIDED')) AS de_compras_anuladas
  FROM inventory_units u;

-- 4. Identidades repetidas en una misma cuenta (siempre 0 antes de publicar el código).
SELECT (SELECT count(*) FROM (SELECT 1 FROM inventory_units GROUP BY "ownerId", imei1 HAVING count(*) > 1) r) AS imei1_repetidos,
       (SELECT count(*) FROM (SELECT 1 FROM inventory_units WHERE imei2 IS NOT NULL GROUP BY "ownerId", imei2 HAVING count(*) > 1) r) AS imei2_repetidos,
       (SELECT count(*) FROM (SELECT 1 FROM inventory_units WHERE serial IS NOT NULL GROUP BY "ownerId", serial HAVING count(*) > 1) r) AS seriales_repetidos;

-- 5. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM inventory_units) AS equipos, (SELECT count(*) FROM inventory_unit_events) AS eventos, (SELECT coalesce(sum(version), 0) FROM inventory_units) AS versiones,
       (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS disponibles, (SELECT coalesce(sum("damagedStock"), 0) FROM inventory_items) AS averiadas,
       (SELECT coalesce(sum("atSupplierStock"), 0) FROM inventory_items) AS en_proveedor, (SELECT count(*) FROM inventory_movements) AS movimientos,
       (SELECT count(*) FROM purchases) AS compras, (SELECT count(*) FROM purchase_line_units) AS equipos_comprados, (SELECT count(*) FROM "Sale") AS ventas;

-- 6. Registro de Prisma de las últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261222100000_purchases', '20261223100000_entry_average_cost', '20261223200000_release_voided_identity')
 ORDER BY started_at;

-- 7. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 8. SOLO DESPUÉS de migrar: equipos con el IMEI liberado (0 hasta que alguien registre otra vez el de una compra anulada) y liberados sin que
--    se anulara su compra (siempre 0).
SELECT count(*) AS equipos_liberados,
       count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM inventory_unit_events e WHERE e."unitId" = u.id AND e.action = 'PURCHASE_VOIDED')) AS liberados_sin_anulacion
  FROM inventory_units u WHERE u."identityReleasedAt" IS NOT NULL;

ROLLBACK;
