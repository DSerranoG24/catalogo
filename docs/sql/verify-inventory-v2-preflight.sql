-- SOLO LECTURA. Comprobación previa a la migración 20261201100000_inventory_v2_base (Inventario v2, I-1).
--
-- Uso: ejecutar en el editor SQL de la base que se va a migrar. No modifica nada: la transacción es
-- READ ONLY y termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última
-- sentencia: ejecuta cada SELECT por separado.
--
-- Esperado ANTES de aplicar:
--   1. Objetos con los nombres que crea la migración: 0 filas.
--   2. Columnas nuevas de inventory_items: 0 filas.
--   3. Registro de Prisma: F2-1 (20261130100000_receivables_portfolio) aplicada y sin revertir; I-1 sin fila.
--   4. Artículos: informativo (anota las cifras). Además, sin_nombre = 0: la referencia que se crea para cada
--      artículo exige un nombre no vacío y, si algún artículo lo tuviera vacío, la migración fallaría sin cambios.
--   5. Transacciones abiertas con más de un minuto: informativo. La migración espera como máximo 5 s por cada
--      bloqueo (lock_timeout) y, si no lo obtiene, falla sin cambios.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 30 filas: 2 tablas, 3 tipos, 8 funciones, 8 triggers y 9 índices.
--   2 → 11 filas.
--   3 → I-1 con aplicada = true y revertida = false.
--   4 → los mismos articulos y sin_nombre; referencias = articulos; con_referencia = articulos; con_clave = articulos;
--       categorias = 0.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (deben no existir).
SELECT 'table' AS clase, c.relname AS nombre
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('inventory_products', 'inventory_categories')
UNION ALL
SELECT 'type', t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = current_schema() AND t.typname IN ('InventoryProductKind', 'InventoryProductStatus', 'InventoryItemCondition')
UNION ALL
SELECT 'function', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname IN ('inventory_search_normalize', 'inventory_search_key', 'inventory_refresh_search_keys',
   'inventory_item_v2_guard', 'inventory_item_name_follows', 'inventory_product_guard', 'inventory_product_search_keys',
   'inventory_compatibility_search_keys')
UNION ALL
SELECT 'trigger', tg.tgname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND tg.tgname IN ('inventory_item_v2_guard', 'inventory_item_name_follows', 'inventory_product_guard',
   'inventory_product_search_keys', 'item_compatibilities_search_keys', 'compatibility_sets_search_keys',
   'device_model_names_search_keys', 'device_models_search_keys')
UNION ALL
SELECT 'index', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'i'
   AND c.relname IN ('inventory_categories_id_ownerId_key', 'inventory_categories_ownerId_position_id_idx', 'inventory_categories_owner_name_key',
     'inventory_products_id_ownerId_key', 'inventory_products_ownerId_status_name_idx', 'inventory_products_ownerId_categoryId_idx',
     'inventory_products_primaryImageId_idx', 'inventory_items_userId_barcode_key', 'inventory_items_productId_userId_idx');

-- 2. Columnas nuevas de inventory_items (deben no existir).
SELECT 'inventory_items.' || column_name AS nuevo FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'inventory_items'
   AND column_name IN ('productId', 'attribute1Name', 'attribute1Value', 'attribute2Name', 'attribute2Value', 'attribute3Name',
     'attribute3Value', 'condition', 'barcode', 'warrantyDays', 'searchKey');

-- 3. Registro de Prisma: F2-1 aplicada (aplicada = true, revertida = false) y I-1 todavía sin fila.
SELECT migration_name, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida FROM _prisma_migrations
 WHERE migration_name IN ('20261130100000_receivables_portfolio', '20261201100000_inventory_v2_base') ORDER BY migration_name;

-- 4. Artículos (antes: articulos y sin_nombre; sin_nombre debe ser 0). Las otras columnas solo existen después:
--    ejecuta 4b únicamente tras aplicar.
SELECT count(*) AS articulos, count(*) FILTER (WHERE length(btrim(name)) = 0) AS sin_nombre FROM inventory_items;

-- 4b. Solo DESPUÉS de aplicar (antes falla porque las tablas y columnas no existen).
-- SELECT (SELECT count(*) FROM inventory_items) AS articulos,
--        (SELECT count(*) FROM inventory_products) AS referencias,
--        (SELECT count(*) FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId") AS con_referencia,
--        (SELECT count(*) FROM inventory_items WHERE "searchKey" IS NOT NULL) AS con_clave,
--        (SELECT count(*) FROM inventory_categories) AS categorias;

-- 5. Transacciones abiertas con más de un minuto (informativo).
SELECT pid, state, (now() - xact_start)::text AS duracion FROM pg_stat_activity
 WHERE datname = current_database() AND xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid();

ROLLBACK;
