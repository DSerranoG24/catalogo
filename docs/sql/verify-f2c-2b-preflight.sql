-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261223100000_entry_average_cost (F2c-2b: el costo antes y después en las
-- entradas con costo). Runbook: docs/despliegue-f2c-2b.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F2c-2b: 0 filas.
--   2. Reglas del costo de F2c-1, de las que depende: 1 fila.
--   3. Movimientos: informativo (la regla nueva los revisa todos; cuantos menos, más corta la migración).
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, compró ni movió inventario entre medias.
--   5. Registro de Prisma: F2c-1 (20261222100000_purchases) con aplicada = true y revertida = false; ninguna fila de F2c-2b.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por el bloqueo.
--   7. No la ejecutes antes de migrar: las columnas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 3 filas: 2 columnas y 1 regla.  2 → 1 fila.  3 y 4 → lo mismo que antes.  5 → F2c-1 y F2c-2b con aplicada = true y revertida = false.
--   7 → 0 en las dos cuentas hasta publicar el código.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, column_name::text AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'inventory_movements' AND column_name IN ('costBefore', 'costAfter')
UNION ALL SELECT 'regla', conname::text FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname = 'inventory_movements_cost_average_check'
 ORDER BY 1, 2;

-- 2. La regla de F2c-1 de la que depende (1 fila, antes y después).
SELECT conname::text AS regla FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND conname = 'inventory_movements_cost_check';

-- 3. Movimientos que revisa la regla nueva.
SELECT count(*) AS movimientos, count("unitCost") AS con_costo, count(*) FILTER (WHERE origin = 'PURCHASE') AS de_compras FROM inventory_movements;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM inventory_items) AS variantes, (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS disponibles,
       (SELECT coalesce(sum("damagedStock"), 0) FROM inventory_items) AS averiadas, (SELECT coalesce(sum("atSupplierStock"), 0) FROM inventory_items) AS en_proveedor,
       (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT coalesce(sum(delta), 0) FROM inventory_movements) AS unidades_movidas,
       (SELECT coalesce(sum("costTotal"), 0) FROM inventory_movements) AS costo_movido,
       (SELECT count("referenceUnitCost") FROM item_commercial_terms) AS con_costo, (SELECT coalesce(sum("referenceUnitCost"), 0) FROM item_commercial_terms) AS suma_costos,
       (SELECT count(*) FROM purchases) AS compras, (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas;

-- 5. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261222100000_purchases', '20261223100000_entry_average_cost')
 ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar: entradas con costo antes y después (0 hasta publicar el código) y entradas mal formadas (siempre 0).
SELECT count("costAfter") AS entradas_con_promedio, count(*) FILTER (WHERE "costBefore" IS NULL AND "costAfter" <> "unitCost") AS sin_costo_previo_distinto
  FROM inventory_movements;

ROLLBACK;
