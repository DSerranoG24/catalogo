-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261219100000_inventory_item_archive (I-12: «Quitar variante», variantes
-- archivadas). Runbook: docs/despliegue-i-12.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de I-12: 0 filas.
--   2. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, cobró ni movió inventario entre medias.
--   3. Registro de Prisma: F4-6 (20261218100000_service_products_colleague) con aplicada = true y revertida = false; ninguna fila de I-12.
--   4. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por el bloqueo de inventory_items.
--   5. No la ejecutes antes de migrar: sus columnas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 3 filas: 2 columnas y 1 regla.  2 → lo mismo que antes.  3 → F4-6 e I-12 con aplicada = true y revertida = false.
--   5 → 0 en las dos columnas (ninguna variante archivada todavía, y nunca una fecha sin autor).

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name || '.' || column_name AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'inventory_items' AND column_name IN ('archivedAt', 'archivedById')
UNION ALL SELECT 'regla', conname::text FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND conname = 'inventory_items_archived_check'
 ORDER BY 1, 2;

-- 2. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM inventory_items) AS variantes, (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS disponibles,
       (SELECT coalesce(sum("damagedStock"), 0) FROM inventory_items) AS averiadas, (SELECT coalesce(sum("atSupplierStock"), 0) FROM inventory_items) AS en_proveedor,
       (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT coalesce(sum(delta), 0) FROM inventory_movements) AS unidades_movidas,
       (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas, (SELECT count(*) FROM "SaleLine") AS lineas_de_venta,
       (SELECT count(*) FROM order_items) AS lineas_de_pedido, (SELECT count(*) FROM inventory_units) AS equipos;

-- 3. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261218100000_service_products_colleague', '20261219100000_inventory_item_archive')
 ORDER BY started_at;

-- 4. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 5. SOLO DESPUÉS de migrar: variantes archivadas (0 justo después: la migración no archiva ninguna; luego, las que se quiten) y archivadas sin
-- autor o con autor sin fecha (siempre 0: la regla inventory_items_archived_check lo impide).
SELECT (SELECT count(*) FROM inventory_items WHERE "archivedAt" IS NOT NULL) AS archivadas,
       (SELECT count(*) FROM inventory_items WHERE ("archivedAt" IS NULL) <> ("archivedById" IS NULL)) AS sin_autor_o_fecha;

ROLLBACK;
