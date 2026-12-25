-- SOLO LECTURA. Comprobación previa a la migración 20261202100000_inventory_damaged_buckets (Inventario v2, I-4: averiados).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Objetos con los nombres que crea la migración: 0 filas.
--   2. Columnas nuevas: 0 filas.
--   3. Registro de Prisma: I-1 (20261201100000_inventory_v2_base) con aplicada = true y revertida = false; ninguna fila de I-4.
--   4. Filas que las CHECK nuevas no admitirían: incompatibles = 0 (tipos fuera de IN/OUT/ADJUSTMENT y devoluciones dañadas
--      escritas antes de I-4: nunca debieron existir).
--   5. Libro frente a existencias: 0 filas (stock = suma de los movimientos de cada artículo). Si hay filas, NO impiden la
--      migración, pero anótalas y avisa antes de seguir: después de I-4 la comprobación por cubo las seguiría mostrando.
--   6. Volumen: informativo (anota articulos y movimientos).
--   7. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 9 filas: 1 type, 1 function, 1 trigger, 1 index y 5 constraint.
--   2 → 8 filas (2 en inventory_items y 6 en inventory_movements).
--   3 → I-1 e I-4 con aplicada = true y revertida = false.
--   4 → incompatibles = 0.
--   5 → 0 filas.
--   5b (quita los --) → 0 filas: cada cubo (disponible, averiado y en proveedor) cuadra con su parte del libro, y en_otro_cubo = 0.
--   6 → las mismas cifras que antes.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (deben no existir antes).
SELECT 'type' AS clase, t.typname AS nombre FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = current_schema() AND t.typname = 'InventoryBucket'
UNION ALL
SELECT 'function', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname = 'inventory_transfer_pair'
UNION ALL
SELECT 'trigger', tg.tgname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND tg.tgname = 'inventory_transfer_pair'
UNION ALL
SELECT 'index', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'i' AND c.relname = 'inventory_movements_transferId_idx'
UNION ALL
SELECT 'constraint', co.conname FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
 WHERE n.nspname = current_schema() AND co.conname IN ('inventory_items_buckets_check', 'inventory_movements_bucket_check', 'inventory_movements_transfer_check',
   'inventory_movements_loss_check', 'inventory_movements_supplier_check')
ORDER BY 1, 2;

-- 2. Columnas nuevas (deben no existir antes).
SELECT table_name AS tabla, column_name AS columna FROM information_schema.columns
 WHERE table_schema = current_schema()
   AND ((table_name = 'inventory_items' AND column_name IN ('damagedStock', 'atSupplierStock'))
     OR (table_name = 'inventory_movements' AND column_name IN ('bucket', 'transferId', 'lossUnitCost', 'lossTotal', 'supplierName', 'supplierNote')))
ORDER BY 1, 2;

-- 3. Registro de Prisma de I-1 e I-4.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261201100000_inventory_v2_base', '20261202100000_inventory_damaged_buckets')
 ORDER BY started_at;

-- 4. Filas existentes que las CHECK nuevas de tipo y de rol no admitirían (deben ser 0).
SELECT count(*) AS incompatibles FROM inventory_movements
 WHERE type NOT IN ('IN', 'OUT', 'ADJUSTMENT') OR "saleMovementRole"::text = 'SALE_RETURN_DAMAGED';

-- 5. Libro frente a existencias: artículos cuyo stock no es la suma de sus movimientos (antes y después de I-4).
SELECT i.id AS articulo, i.stock, coalesce(sum(m.delta) FILTER (WHERE m."itemId" IS NOT NULL), 0) AS suma_libro
  FROM inventory_items i LEFT JOIN inventory_movements m ON m."itemId" = i.id
 GROUP BY i.id, i.stock
HAVING i.stock <> coalesce(sum(m.delta) FILTER (WHERE m."itemId" IS NOT NULL), 0)
 ORDER BY i.id LIMIT 50;

-- 5b. SOLO DESPUÉS de aplicar (quita los --): cada cubo cuadra con su parte del libro. Deben ser 0 filas.
-- SELECT i.id AS articulo, i.stock, i."damagedStock", i."atSupplierStock",
--        coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AVAILABLE'), 0) AS libro_disponible,
--        coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'DAMAGED'), 0) AS libro_averiado,
--        coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AT_SUPPLIER'), 0) AS libro_proveedor
--   FROM inventory_items i LEFT JOIN inventory_movements m ON m."itemId" = i.id
--  GROUP BY i.id, i.stock, i."damagedStock", i."atSupplierStock"
-- HAVING i.stock <> coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AVAILABLE'), 0)
--     OR i."damagedStock" <> coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'DAMAGED'), 0)
--     OR i."atSupplierStock" <> coalesce(sum(m.delta) FILTER (WHERE m.bucket = 'AT_SUPPLIER'), 0)
--  ORDER BY i.id LIMIT 50;
-- SELECT count(*) AS en_otro_cubo FROM inventory_movements WHERE bucket <> 'AVAILABLE' OR "transferId" IS NOT NULL;
-- (en_otro_cubo = 0 justo después de migrar; crece cuando se usan los averiados.)

-- 6. Volumen (informativo).
SELECT (SELECT count(*) FROM inventory_items) AS articulos, (SELECT count(*) FROM inventory_movements) AS movimientos;

-- 7. Transacciones abiertas con más de un minuto (idealmente 0 filas).
SELECT pid, state, (now() - xact_start)::text AS duracion, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid()
 ORDER BY duracion DESC;

ROLLBACK;
