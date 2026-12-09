-- SOLO LECTURA. Comprobación antes de publicar C-8 (Catálogo: retirar lo antiguo) y antes de preparar C-8b (borrar las tablas antiguas).
--
-- Uso: pegar en el editor SQL de Supabase. No modifica nada: la transacción es READ ONLY y termina en ROLLBACK. El editor de
-- Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa Run).
-- Ninguna consulta muestra nombres, teléfonos ni textos: solo cuentas.
--
-- C-8 no tiene migración: este archivo no bloquea su publicación. Sirve para saber qué queda en las tablas antiguas y decidir C-8b.
--
-- Esperado:
--   1. Filas de las tablas antiguas: products, product_images, product_reviews, categories e "InventoryPublication" en 0 si los
--      6 catálogos antiguos se borraron en C-1b. Con más de 0, anota cada número: C-8b no se prepara hasta saber de quién son.
--   2. Líneas de pedido que apuntan a un producto antiguo: informativo. Son pedidos anteriores a C-4; conservan su copia (nombre,
--      precio, cantidad). C-8b quita la columna productId, no las líneas.
--   3. Pedidos antiguos sin convertir que solo se podrían convertir por el producto antiguo: 0 esperado. Con más de 0, esos pedidos
--      dejarían de poder convertirse en venta tras C-8b: avisa antes de seguir.
--   4. Banners que apuntan a un producto o una categoría que ya no existe en Inventario: informativo. La tienda ya los omite.
--   5. Tareas de limpieza de fotos pendientes: informativo. Deben bajar solas (el trabajo corre en la API).
--   6. Registro de Prisma: la última migración aplicada es 20261209100000_store_operations (C-7b), aplicada y no revertida.

BEGIN TRANSACTION READ ONLY;

-- 1. Filas de cada tabla antigua.
SELECT 'products' AS tabla, count(*) AS filas FROM products
UNION ALL SELECT 'products activos', count(*) FROM products WHERE active
UNION ALL SELECT 'product_images', count(*) FROM product_images
UNION ALL SELECT 'product_reviews', count(*) FROM product_reviews
UNION ALL SELECT 'categories', count(*) FROM categories
UNION ALL SELECT 'InventoryPublication', count(*) FROM "InventoryPublication"
UNION ALL SELECT 'catálogos con productos antiguos', count(DISTINCT "catalogId") FROM products;

-- 2. Líneas de pedido con un producto antiguo (productId), y cuántas también tienen la variante.
SELECT count(*) AS lineas_con_producto_antiguo,
       count(*) FILTER (WHERE "inventoryItemId" IS NOT NULL) AS tambien_con_variante
  FROM order_items WHERE "productId" IS NOT NULL;

-- 3. Pedidos sin convertir cuyas líneas solo llegan al inventario por el producto antiguo (products."inventoryItemId").
SELECT count(DISTINCT o.id) AS pedidos_que_dependen_del_producto_antiguo
  FROM orders o JOIN order_items i ON i."orderId" = o.id
 WHERE i."inventoryItemId" IS NULL AND i."productId" IS NOT NULL
   AND o.status IN ('PENDING', 'CONFIRMED')
   AND NOT EXISTS (SELECT 1 FROM "Sale" s WHERE s."sourceOrderId" = o.id);

-- 4. Banners con destino de producto o categoría que no está en el Inventario de su dueño.
SELECT b."linkType" AS tipo, count(*) AS banners_sin_destino
  FROM catalog_banners b JOIN catalogs c ON c.id = b."catalogId"
 WHERE (b."linkType" = 'PRODUCT' AND NOT EXISTS (SELECT 1 FROM inventory_products p WHERE p.id = b."linkValue" AND p."ownerId" = c."userId"))
    OR (b."linkType" = 'CATEGORY' AND NOT EXISTS (SELECT 1 FROM inventory_categories k WHERE k.id = b."linkValue" AND k."ownerId" = c."userId"))
 GROUP BY b."linkType" ORDER BY 1;

-- 5. Tareas de limpieza de fotos pendientes y la más antigua.
SELECT count(*) AS tareas_pendientes, min("createdAt") AS la_mas_antigua FROM product_image_cleanup_tasks;

-- 6. Últimas migraciones registradas.
SELECT migration_name, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations ORDER BY started_at DESC LIMIT 3;

ROLLBACK;
