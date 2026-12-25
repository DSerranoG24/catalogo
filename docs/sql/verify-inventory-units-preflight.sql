-- SOLO LECTURA. Comprobación previa a la migración 20261203100000_inventory_units (Inventario v2, I-5a: celulares por IMEI).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Objetos con los nombres que crea la migración: 0 filas.
--   2. Columna nueva unitId en inventory_movements: 0 filas.
--   3. Registro de Prisma: I-1 (20261201100000_inventory_v2_base) e I-4 (20261202100000_inventory_damaged_buckets) con
--      aplicada = true y revertida = false; ninguna fila de I-5a.
--   4. Referencias de tipo UNIT: referencias_unit = 0 (la API publicada solo crea QUANTITY; una UNIT sin unidades descuadraría).
--   5. Cada cubo frente al libro (la 5b de I-4): 0 filas. Si hay filas, NO impiden la migración, pero anota los id y avisa.
--   6. Volumen: informativo (anota articulos, movimientos y ventas).
--   7. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 29 filas: 5 constraint, 8 function, 2 index, 3 table, 10 trigger y 1 type.
--   2 → 1 fila (inventory_movements.unitId).
--   3 → I-1, I-4 e I-5a con aplicada = true y revertida = false.
--   4 → referencias_unit = 0 (hasta que se cree o convierta la primera desde la API nueva).
--   5 → 0 filas.
--   5b (quita los --) → 0 filas: en las variantes UNIT, stock = unidades AVAILABLE, averiados = DAMAGED + IN_REPAIR y en
--      proveedor = AT_SUPPLIER; y unidades = 0, movimientos_con_unidad = 0, ventas_con_unidades = 0 justo después de migrar.
--   6 → las mismas cifras que antes.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (deben no existir antes).
SELECT 'type' AS clase, t.typname AS nombre FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = current_schema() AND t.typname = 'InventoryUnitStatus'
UNION ALL
SELECT 'table', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('inventory_units', 'inventory_unit_events', 'sale_line_units')
UNION ALL
SELECT 'function', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname IN ('inventory_unit_guard', 'inventory_unit_event_guard', 'inventory_unit_history', 'inventory_unit_counters_check',
   'inventory_unit_counters', 'inventory_movement_unit_guard', 'inventory_product_kind_guard', 'sale_line_unit_guard')
UNION ALL
SELECT 'trigger', tg.tgname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND NOT tg.tgisinternal AND tg.tgname IN ('inventory_unit_guard', 'inventory_unit_event_guard', 'inventory_unit_event_no_truncate',
   'inventory_unit_history', 'inventory_unit_counters', 'inventory_item_unit_counters', 'inventory_product_unit_counters', 'inventory_movement_unit_guard',
   'inventory_product_kind_guard', 'sale_line_unit_guard')
UNION ALL
SELECT 'index', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'i' AND c.relname IN ('inventory_movements_unitId_idx', 'sale_line_units_open_unit_key')
UNION ALL
SELECT 'constraint', co.conname FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
 WHERE n.nspname = current_schema() AND co.conname IN ('inventory_movements_unitId_itemId_fkey', 'inventory_movements_unit_check', 'inventory_units_valid_check',
   'inventory_unit_events_valid_check', 'sale_line_units_valid_check')
ORDER BY 1, 2;

-- 2. Columna nueva (debe no existir antes).
SELECT table_name AS tabla, column_name AS columna FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'inventory_movements' AND column_name = 'unitId';

-- 3. Registro de Prisma de I-1, I-4 e I-5a.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261201100000_inventory_v2_base', '20261202100000_inventory_damaged_buckets', '20261203100000_inventory_units')
 ORDER BY started_at;

-- 4. Referencias de tipo UNIT (deben ser 0 antes: la API publicada no las crea).
SELECT count(*) AS referencias_unit FROM inventory_products WHERE kind = 'UNIT';

-- 5. Cada cubo frente a su parte del libro (antes y después).
SELECT i.id AS articulo, i.stock, i."damagedStock", i."atSupplierStock",
       coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AVAILABLE'), 0) AS libro_disponible,
       coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'DAMAGED'), 0) AS libro_averiado,
       coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AT_SUPPLIER'), 0) AS libro_proveedor
  FROM inventory_items i LEFT JOIN inventory_movements m ON m."itemId" = i.id
 GROUP BY i.id, i.stock, i."damagedStock", i."atSupplierStock"
HAVING i.stock <> coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AVAILABLE'), 0)
    OR i."damagedStock" <> coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'DAMAGED'), 0)
    OR i."atSupplierStock" <> coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AT_SUPPLIER'), 0)
 ORDER BY i.id LIMIT 50;

-- 5b. SOLO DESPUÉS de aplicar (quita los --): en las variantes UNIT, cada cubo = sus unidades. Deben ser 0 filas.
-- SELECT i.id AS articulo, i.stock, i."damagedStock", i."atSupplierStock",
--        count(u.id) FILTER (WHERE u.status = 'AVAILABLE') AS unidades_disponibles,
--        count(u.id) FILTER (WHERE u.status IN ('DAMAGED', 'IN_REPAIR')) AS unidades_averiadas,
--        count(u.id) FILTER (WHERE u.status = 'AT_SUPPLIER') AS unidades_en_proveedor
--   FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
--   LEFT JOIN inventory_units u ON u."itemId" = i.id
--  WHERE p.kind = 'UNIT'
--  GROUP BY i.id, i.stock, i."damagedStock", i."atSupplierStock"
-- HAVING i.stock <> count(u.id) FILTER (WHERE u.status = 'AVAILABLE')
--     OR i."damagedStock" <> count(u.id) FILTER (WHERE u.status IN ('DAMAGED', 'IN_REPAIR'))
--     OR i."atSupplierStock" <> count(u.id) FILTER (WHERE u.status = 'AT_SUPPLIER')
--  ORDER BY i.id LIMIT 50;
-- SELECT (SELECT count(*) FROM inventory_units) AS unidades, (SELECT count(*) FROM inventory_movements WHERE "unitId" IS NOT NULL) AS movimientos_con_unidad,
--        (SELECT count(*) FROM sale_line_units) AS ventas_con_unidades;
-- (Las tres cifras son 0 justo después de migrar; crecen cuando se usan los celulares por IMEI.)

-- 6. Volumen (informativo).
SELECT (SELECT count(*) FROM inventory_items) AS articulos, (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT count(*) FROM "Sale") AS ventas;

-- 7. Transacciones abiertas con más de un minuto (idealmente 0 filas).
SELECT pid, state, (now() - xact_start)::text AS duracion, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid()
 ORDER BY duracion DESC;

ROLLBACK;
