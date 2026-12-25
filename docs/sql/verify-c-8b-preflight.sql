-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261210200000_drop_legacy_catalog (Catálogo C-8b, despliegue 2).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Objetos antiguos: 8 filas (5 tablas, la columna order_items.productId y 2 tipos).
--   2. Filas de las tablas antiguas: todas 0. Si alguna no es 0, la migración se negará entera: detente y avisa.
--   3. Líneas de pedido con producto antiguo: 0. Si no es 0, la migración se negará entera: detente y avisa.
--   4. Guarda de cuenta cerrada: menciona_tablas_antiguas = true y 8 triggers.
--   5. Registro de Prisma: I-8a (20261210100000_inventory_product_images) con aplicada = true y revertida = false; ninguna fila de C-8b.
--   6. Huella de tienda, pedidos y ventas: informativo. Anótala: después de migrar debe ser idéntica.
--   7. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar, antes de publicar el código:
--   1 → 0 filas.
--   2 y 3 → dan error («no existe la relación» o «no existe la columna»). Es lo esperado: ya no existen.
--   4 → menciona_tablas_antiguas = false y 4 triggers (catalogs, orders, catalog_banners y order_items).
--   5 → I-8a y C-8b con aplicada = true y revertida = false.
--   6 → las mismas cifras que antes.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos antiguos (8 filas antes, 0 después).
SELECT 'tabla' AS tipo, c.relname AS nombre FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('products', 'product_images', 'product_reviews', 'categories', 'InventoryPublication')
UNION ALL
SELECT 'columna', 'order_items.productId' FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'order_items' AND column_name = 'productId'
UNION ALL
SELECT 'tipo', t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = current_schema() AND t.typname IN ('ReviewStatus', 'InventoryPublicationStatus')
ORDER BY 1, 2;

-- 2. Filas de las tablas antiguas (todas 0 antes; error después).
SELECT (SELECT count(*) FROM products)::int AS products, (SELECT count(*) FROM product_images)::int AS product_images,
       (SELECT count(*) FROM product_reviews)::int AS product_reviews, (SELECT count(*) FROM categories)::int AS categories,
       (SELECT count(*) FROM "InventoryPublication")::int AS publicaciones;

-- 3. Líneas de pedido con producto antiguo (0 antes; error después).
SELECT count(*)::int AS lineas_con_producto_antiguo FROM order_items WHERE "productId" IS NOT NULL;

-- 4. Guarda de cuenta cerrada: si su código nombra tablas antiguas y cuántos triggers la usan.
SELECT (SELECT bool_or(p.prosrc LIKE '%product_images%' OR p.prosrc LIKE '%''products''%') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = current_schema() AND p.proname = 'guard_closed_catalog_write') AS menciona_tablas_antiguas,
       (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE n.nspname = current_schema() AND p.proname = 'guard_closed_catalog_write' AND NOT t.tgisinternal)::int AS triggers;

-- 5. Registro de Prisma.
SELECT migration_name, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261210100000_inventory_product_images', '20261210200000_drop_legacy_catalog')
 ORDER BY migration_name, started_at;

-- 6. Huella de tienda, pedidos y ventas (debe ser idéntica antes y después).
SELECT (SELECT count(*) FROM catalogs)::int AS catalogos, (SELECT count(*) FROM catalog_banners)::int AS banners,
       (SELECT count(*) FROM orders)::int AS pedidos, (SELECT count(*) FROM order_items)::int AS lineas_de_pedido,
       (SELECT coalesce(sum(subtotal), 0) FROM order_items)::bigint AS subtotal_lineas,
       (SELECT count(*) FROM "Sale")::int AS ventas, (SELECT count(*) FROM inventory_items)::int AS variantes;

-- 7. Transacciones abiertas con más de un minuto.
SELECT pid, state, (now() - xact_start)::text AS duracion FROM pg_stat_activity
 WHERE xact_start < now() - interval '1 minute' AND pid <> pg_backend_pid();

ROLLBACK;
