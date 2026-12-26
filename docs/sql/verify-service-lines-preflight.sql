-- SOLO LECTURA. Comprobación previa a la migración 20261205100000_service_lines (Inventario v2, I-7: servicios en Vender).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Objetos nuevos (la CHECK de la línea): 0 filas.
--   2. Columna nueva "SaleLine"."listPrice": 0 filas.
--   3. Funciones con la regla de servicios: con_regla_de_servicios = 0 (existen las dos de I-5a, sin la regla).
--   4. Registro de Prisma: I-5a (20261203100000_inventory_units) e I-6 (20261204100000_warranties) con aplicada = true y revertida = false;
--      ninguna fila de I-7.
--   5. Referencias de tipo SERVICE: servicios = 0 (la API publicada no las crea).
--   6. Cada cubo frente al libro: 0 filas. Si hay filas, NO impiden la migración, pero anota los id y avisa.
--   7. Volumen: informativo (anota articulos, movimientos y lineas_de_venta).
--   8. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 1 fila (constraint SaleLine_list_price_check).
--   2 → 1 fila ("SaleLine"."listPrice").
--   3 → con_regla_de_servicios = 2 (inventory_movement_unit_guard e inventory_unit_counters_check).
--   4 → I-5a, I-6 e I-7 con aplicada = true y revertida = false.
--   5 → servicios = 0. 6 → 0 filas.
--   6b (quita los --) → lineas_con_precio_de_lista = 0 y servicios_con_existencias = 0 justo después de migrar.
--   7 → las mismas cifras que antes.

BEGIN TRANSACTION READ ONLY;

-- 1. Objeto nuevo (debe no existir antes).
SELECT 'constraint' AS clase, co.conname AS nombre FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
 WHERE n.nspname = current_schema() AND co.conname = 'SaleLine_list_price_check';

-- 2. Columna nueva (debe no existir antes).
SELECT table_name AS tabla, column_name AS columna FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'SaleLine' AND column_name = 'listPrice';

-- 3. Las dos funciones de I-5a que la migración sustituye: cuántas tienen ya la regla de servicios.
SELECT count(*) FILTER (WHERE p.prosrc LIKE '%INVENTORY_SERVICE_NO_STOCK%') AS con_regla_de_servicios, count(*) AS funciones
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname IN ('inventory_movement_unit_guard', 'inventory_unit_counters_check');

-- 4. Registro de Prisma de I-5a, I-6 e I-7.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261203100000_inventory_units', '20261204100000_warranties', '20261205100000_service_lines')
 ORDER BY started_at;

-- 5. Referencias de tipo SERVICE (deben ser 0 antes).
SELECT count(*) AS servicios FROM inventory_products WHERE kind = 'SERVICE';

-- 6. Cada cubo frente a su parte del libro (antes y después).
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

-- 6b. SOLO DESPUÉS de aplicar (quita los --).
-- SELECT (SELECT count(*) FROM "SaleLine" WHERE "listPrice" IS NOT NULL) AS lineas_con_precio_de_lista,
--        (SELECT count(*) FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" WHERE p.kind = 'SERVICE'
--          AND (i.stock <> 0 OR i."damagedStock" <> 0 OR i."atSupplierStock" <> 0)) AS servicios_con_existencias;
-- (lineas_con_precio_de_lista crece con cada servicio vendido; servicios_con_existencias es siempre 0.)

-- 7. Volumen (informativo).
SELECT (SELECT count(*) FROM inventory_items) AS articulos, (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT count(*) FROM "SaleLine") AS lineas_de_venta;

-- 8. Transacciones abiertas con más de un minuto (idealmente 0 filas).
SELECT pid, state, (now() - xact_start)::text AS duracion, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid()
 ORDER BY duracion DESC;

ROLLBACK;
