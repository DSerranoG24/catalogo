-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261207100000_catalog_block_schema (Catálogo, C-2).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Catálogos, productos del catálogo, pedidos y líneas de pedido: 0 en las cuatro columnas.
--   2. Dueños con más de un catálogo (los archivados cuentan): 0 filas. Con una fila, la migración fallaría completa.
--   3. Tablas, reglas, índices, funciones y triggers nuevos: 0 filas.
--   4. Columnas nuevas: 0 filas.
--   5. Tipos de los importes de los pedidos: 3 filas, las tres «integer».
--   6. Registro de Prisma: V-1 (20261206100000_sale_line_discount_reason) con aplicada = true y revertida = false; ninguna fila de C-2.
--   7. Referencias que quedarán ocultas en la tienda: informativo. Anota el total.
--   8. Huella de ventas y precios: informativo. Anótala: después de migrar debe ser idéntica.
--   9. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar, antes de publicar el código:
--   1 → las mismas cifras. 2 → 0 filas.
--   3 → 16 filas. 4 → 10 filas. 5 → 3 filas, las tres «bigint».
--   6 → V-1 y C-2 con aplicada = true y revertida = false.
--   7 y 8 → las mismas cifras que antes.
--   7b y 8b (quita los --) → ver cada una.

BEGIN TRANSACTION READ ONLY;

-- 1. Catálogos, productos y pedidos (se esperan 0).
SELECT (SELECT count(*) FROM catalogs) AS catalogos, (SELECT count(*) FROM products) AS productos,
       (SELECT count(*) FROM orders) AS pedidos, (SELECT count(*) FROM order_items) AS lineas_de_pedido;

-- 2. Dueños con más de un catálogo (debe dar 0 filas).
SELECT "userId" AS dueno, count(*) AS catalogos, count(*) FILTER (WHERE "archivedAt" IS NOT NULL) AS archivados
  FROM catalogs GROUP BY "userId" HAVING count(*) > 1 ORDER BY count(*) DESC;

-- 3. Tablas, reglas, índices, funciones y triggers nuevos (deben no existir antes).
SELECT 'tabla' AS clase, table_name::text AS nombre FROM information_schema.tables
 WHERE table_schema = current_schema() AND table_name IN ('store_category_settings', 'business_profiles')
UNION ALL
SELECT 'regla', co.conname::text FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
 WHERE n.nspname = current_schema() AND co.conname IN ('item_commercial_terms_offer_check',
   'store_category_settings_position_check', 'store_category_settings_categoryId_ownerId_fkey', 'business_profiles_valid_check',
   'business_profiles_ownerId_fkey', 'order_items_inventoryItemId_fkey', 'order_items_productRefId_fkey')
UNION ALL
SELECT 'indice', indexname::text FROM pg_indexes
 WHERE schemaname = current_schema() AND indexname IN ('catalogs_userId_key', 'order_items_inventoryItemId_idx', 'order_items_productRefId_idx')
UNION ALL
SELECT 'funcion', p.proname::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname IN ('item_offer_below_list_guard', 'order_item_inventory_guard')
UNION ALL
SELECT 'trigger', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND t.tgname IN ('item_commercial_terms_offer_guard', 'order_items_inventory_guard')
 ORDER BY 1, 2;

-- 4. Columnas nuevas en tablas que ya existen (deben no existir antes).
SELECT table_name::text AS tabla, column_name::text AS columna, data_type::text AS tipo, is_nullable::text AS admite_nulo, column_default::text AS por_defecto
  FROM information_schema.columns
 WHERE table_schema = current_schema() AND (table_name::text, column_name::text) IN (('inventory_products', 'storeHidden'), ('inventory_products', 'featuredAt'),
   ('item_commercial_terms', 'offerPrice'), ('item_commercial_terms', 'offerStartsOn'), ('item_commercial_terms', 'offerEndsOn'),
   ('SaleLine', 'offerApplied'), ('order_items', 'inventoryItemId'), ('order_items', 'productRefId'), ('order_items', 'variantLabel'), ('order_items', 'offerApplied'))
 ORDER BY 1, 2;

-- 5. Tipos de los importes de los pedidos (integer antes, bigint después).
SELECT table_name::text AS tabla, column_name::text AS columna, data_type::text AS tipo FROM information_schema.columns
 WHERE table_schema = current_schema() AND (table_name::text, column_name::text) IN (('orders', 'total'), ('order_items', 'unitPrice'), ('order_items', 'subtotal'))
 ORDER BY 1, 2;

-- 6. Registro de Prisma de V-1 y C-2.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261206100000_sale_line_discount_reason', '20261207100000_catalog_block_schema')
 ORDER BY started_at;

-- 7. Referencias que quedarán ocultas en la tienda: todas las que existan al migrar.
SELECT count(*) AS referencias, count(*) FILTER (WHERE status = 'ACTIVE') AS activas, count(*) FILTER (WHERE status = 'ARCHIVED') AS archivadas
  FROM inventory_products;

-- 7b. SOLO DESPUÉS de aplicar (quita los --). ocultas = referencias si nadie creó una entre medias; visibles = las creadas después de migrar.
-- SELECT count(*) FILTER (WHERE "storeHidden") AS ocultas, count(*) FILTER (WHERE NOT "storeHidden") AS visibles,
--        count(*) FILTER (WHERE "featuredAt" IS NOT NULL) AS destacadas FROM inventory_products;

-- 8. Huella de ventas y precios (anótala: después debe ser idéntica si nadie vendió ni cambió precios entre medias).
SELECT (SELECT count(*) FROM "SaleLine") AS lineas_de_venta, (SELECT coalesce(sum("lineTotal"), 0) FROM "SaleLine") AS total_de_lineas,
       (SELECT count(*) FROM item_commercial_terms) AS precios, (SELECT coalesce(sum("unitSalePrice"), 0) FROM item_commercial_terms) AS suma_de_precios,
       (SELECT coalesce(sum(version), 0) FROM item_commercial_terms) AS suma_de_versiones, (SELECT coalesce(sum(version), 0) FROM inventory_products) AS versiones_de_referencias;

-- 8b. SOLO DESPUÉS de aplicar (quita los --): 0 en las cuatro columnas. Nada se rellena ni se copia.
-- SELECT (SELECT count(*) FROM "SaleLine" WHERE "offerApplied") AS lineas_con_oferta, (SELECT count(*) FROM item_commercial_terms WHERE "offerPrice" IS NOT NULL) AS ofertas,
--        (SELECT count(*) FROM store_category_settings) AS ajustes_de_categoria, (SELECT count(*) FROM business_profiles) AS negocios;

-- 9. Transacciones abiertas con más de un minuto (idealmente 0 filas).
SELECT pid, state, (now() - xact_start)::text AS duracion, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid()
 ORDER BY duracion DESC;

ROLLBACK;
