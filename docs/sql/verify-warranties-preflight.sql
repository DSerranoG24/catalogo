-- SOLO LECTURA. Comprobación previa a la migración 20261204100000_warranties (Inventario v2, I-6: garantías vendidas y reclamos).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Objetos con los nombres que crea la migración: 0 filas.
--   2. Columna nueva warrantyClaimId en inventory_movements: 0 filas.
--   3. Registro de Prisma: I-1, I-4 e I-5a (20261203100000_inventory_units) con aplicada = true y revertida = false; ninguna fila de I-6.
--   4. Filas que las CHECK sustituidas no admitirían: incompatibles = 0.
--   5. Cada cubo frente al libro: 0 filas. Si hay filas, NO impiden la migración, pero anota los id y avisa.
--   5b. En las variantes UNIT, cada cubo = sus unidades: 0 filas.
--   6. Volumen: informativo (anota articulos, movimientos, ventas y entregadas).
--   7. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 23 filas: 5 constraint, 4 function, 4 index, 3 table, 6 trigger y 1 type.
--   2 → 1 fila (inventory_movements.warrantyClaimId).
--   3 → I-1, I-4, I-5a e I-6 con aplicada = true y revertida = false.
--   4 → incompatibles = 0.
--   5 y 5b → 0 filas.
--   5c (quita los --) → garantias = 0, reclamos = 0, movimientos_de_garantia = 0 justo después de migrar (sin relleno).
--   6 → las mismas cifras que antes.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (deben no existir antes).
SELECT 'type' AS clase, t.typname AS nombre FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = current_schema() AND t.typname = 'WarrantyClaimStatus'
UNION ALL
SELECT 'table', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('sale_line_warranties', 'warranty_claims', 'warranty_claim_events')
UNION ALL
SELECT 'function', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname IN ('sale_line_warranty_guard', 'warranty_claim_guard', 'warranty_claim_event_guard', 'warranty_claim_history')
UNION ALL
SELECT 'trigger', tg.tgname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND NOT tg.tgisinternal AND tg.tgname IN ('sale_line_warranty_guard', 'sale_line_warranty_no_truncate', 'warranty_claim_guard',
   'warranty_claim_event_guard', 'warranty_claim_event_no_truncate', 'warranty_claim_history')
UNION ALL
SELECT 'index', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'i' AND c.relname IN ('inventory_movements_warrantyClaimId_idx', 'sale_line_warranties_line_key', 'sale_line_warranties_unit_key', 'warranty_claims_open_key')
UNION ALL
SELECT 'constraint', co.conname FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
 WHERE n.nspname = current_schema() AND co.conname IN ('sale_line_warranties_valid_check', 'warranty_claims_valid_check', 'warranty_claim_events_valid_check',
   'inventory_movements_warranty_check', 'inventory_movements_warrantyClaimId_fkey')
ORDER BY 1, 2;

-- 2. Columna nueva (debe no existir antes).
SELECT table_name AS tabla, column_name AS columna FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'inventory_movements' AND column_name = 'warrantyClaimId';

-- 3. Registro de Prisma de I-1, I-4, I-5a e I-6.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261201100000_inventory_v2_base', '20261202100000_inventory_damaged_buckets', '20261203100000_inventory_units', '20261204100000_warranties')
 ORDER BY started_at;

-- 4. Filas existentes que las CHECK sustituidas no admitirían (deben ser 0): orígenes del libro, acciones de equipos y liberaciones de
--    equipos de venta fuera de lo conocido.
SELECT (SELECT count(*) FROM inventory_movements WHERE origin NOT IN ('MANUAL', 'INVENTORY_BATCH', 'SALE'))
     + (SELECT count(*) FROM inventory_unit_events WHERE action NOT IN ('RECEIVED', 'CONVERTED', 'SUPPLIER_REPLACEMENT', 'SALE_RESERVED', 'SALE_SOLD', 'SALE_DELIVERED',
          'SALE_CANCELLED', 'SALE_RETURN_RESELLABLE', 'SALE_RETURN_DAMAGED', 'DAMAGE', 'REPAIR', 'SEND_TO_SUPPLIER', 'RETURN_FROM_SUPPLIER', 'SUPPLIER_WRITE_OFF', 'WRITE_OFF', 'REPLACED_BY_SUPPLIER'))
     + (SELECT count(*) FROM sale_line_units WHERE "releaseKind" IS NOT NULL AND "releaseKind" NOT IN ('CANCELLED', 'RETURNED_RESELLABLE', 'RETURNED_DAMAGED'))
       AS incompatibles;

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

-- 5b. En las variantes UNIT, cada cubo = sus unidades (antes y después).
SELECT i.id AS articulo, i.stock, i."damagedStock", i."atSupplierStock",
       count(u.id) FILTER (WHERE u.status = 'AVAILABLE') AS unidades_disponibles,
       count(u.id) FILTER (WHERE u.status IN ('DAMAGED', 'IN_REPAIR')) AS unidades_averiadas,
       count(u.id) FILTER (WHERE u.status = 'AT_SUPPLIER') AS unidades_en_proveedor
  FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
  LEFT JOIN inventory_units u ON u."itemId" = i.id
 WHERE p.kind = 'UNIT'
 GROUP BY i.id, i.stock, i."damagedStock", i."atSupplierStock"
HAVING i.stock <> count(u.id) FILTER (WHERE u.status = 'AVAILABLE')
    OR i."damagedStock" <> count(u.id) FILTER (WHERE u.status IN ('DAMAGED', 'IN_REPAIR'))
    OR i."atSupplierStock" <> count(u.id) FILTER (WHERE u.status = 'AT_SUPPLIER')
 ORDER BY i.id LIMIT 50;

-- 5c. SOLO DESPUÉS de aplicar (quita los --): sin relleno, todo en 0 justo después de migrar.
-- SELECT (SELECT count(*) FROM sale_line_warranties) AS garantias, (SELECT count(*) FROM warranty_claims) AS reclamos,
--        (SELECT count(*) FROM inventory_movements WHERE origin = 'WARRANTY') AS movimientos_de_garantia;
-- (Las tres cifras crecen con las entregas de variantes con garantía y con los reclamos.)

-- 6. Volumen (informativo).
SELECT (SELECT count(*) FROM inventory_items) AS articulos, (SELECT count(*) FROM inventory_movements) AS movimientos,
       (SELECT count(*) FROM "Sale") AS ventas, (SELECT count(*) FROM "Sale" WHERE status = 'DELIVERED') AS entregadas;

-- 7. Transacciones abiertas con más de un minuto (idealmente 0 filas).
SELECT pid, state, (now() - xact_start)::text AS duracion, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid()
 ORDER BY duracion DESC;

ROLLBACK;
