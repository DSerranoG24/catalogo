-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261210100000_inventory_product_images (Inventario, I-8a).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Objetos de I-8a (tabla, índice de la foto principal, función, trigger y regla de posición): 0 filas.
--   2. Referencias que se copiarán: informativo. Anota «con_foto_principal». «foto_de_otra_cuenta» debe ser 0.
--      «alt_largo» cuenta los textos alternativos de más de 200 caracteres: la copia los recorta.
--   3 y 3b. Fotos generales: dan error («no existe la relación») porque la tabla aún no existe. Es lo esperado.
--   4. Registro de Prisma: C-7b (20261209100000_store_operations) con aplicada = true y revertida = false; ninguna fila de I-8a.
--   5. Huella de ventas e inventario: informativo. Anótala: después de migrar debe ser idéntica.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar, antes de publicar el código:
--   1 → 5 filas. 2 → las mismas cifras.
--   3 → fotos_generales = referencias_con_general = principales = «con_foto_principal» del paso 2.
--   3b → 0. Más de 0: con la API anterior alguien cambió la foto principal de una referencia entre la migración y el push.
--        No es grave: el dueño la elige otra vez en «Fotos para todas las variantes». Anota el número; la consulta no muestra a nadie.
--   4 → C-7b e I-8a con aplicada = true y revertida = false.
--   5 → las mismas cifras que antes.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos de I-8a (0 filas antes, 5 después).
SELECT 'tabla' AS tipo, c.relname AS nombre FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relname = 'inventory_product_images' AND c.relkind = 'r'
UNION ALL
SELECT 'índice', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relname = 'inventory_product_images_one_primary' AND c.relkind = 'i'
UNION ALL
SELECT 'función', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname = 'inventory_product_images_limit'
UNION ALL
SELECT 'trigger', t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND t.tgname = 'inventory_product_images_limit'
UNION ALL
SELECT 'regla', r.conname FROM pg_constraint r JOIN pg_namespace n ON n.oid = r.connamespace
 WHERE n.nspname = current_schema() AND r.conname = 'inventory_product_images_position_check'
ORDER BY 1, 2;

-- 2. Referencias que se copiarán (informativo; foto_de_otra_cuenta debe ser 0).
SELECT count(*)::int AS referencias, count(p."primaryImageId")::int AS con_foto_principal,
       count(*) FILTER (WHERE p."primaryImageId" IS NOT NULL AND i."userId" IS DISTINCT FROM p."ownerId")::int AS foto_de_otra_cuenta,
       count(*) FILTER (WHERE length(img.alt) > 200)::int AS alt_largo
  FROM inventory_products p
  LEFT JOIN "InventoryItemImage" img ON img.id = p."primaryImageId"
  LEFT JOIN inventory_items i ON i.id = img."inventoryItemId";

-- 3. Fotos generales (solo después de migrar).
SELECT count(*)::int AS fotos_generales, count(DISTINCT "productId")::int AS referencias_con_general, count(*) FILTER (WHERE "isPrimary")::int AS principales
  FROM inventory_product_images;

-- 3b. Referencias cuya foto principal antigua no está entre sus fotos generales (solo después de migrar; debe dar 0).
SELECT count(*)::int AS principal_sin_copiar
  FROM inventory_products p JOIN "InventoryItemImage" img ON img.id = p."primaryImageId"
 WHERE NOT EXISTS (SELECT 1 FROM inventory_product_images g WHERE g."productId" = p.id AND g."storagePath" = img."storagePath");

-- 4. Registro de Prisma.
SELECT migration_name, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261209100000_store_operations', '20261210100000_inventory_product_images')
 ORDER BY migration_name, started_at;

-- 5. Huella de ventas e inventario (debe ser idéntica antes y después).
SELECT (SELECT count(*) FROM "Sale")::int AS ventas, (SELECT count(*) FROM "SaleLine")::int AS lineas,
       (SELECT count(*) FROM inventory_items)::int AS variantes, (SELECT coalesce(sum(stock), 0) FROM inventory_items)::bigint AS existencias,
       (SELECT count(*) FROM inventory_movements)::int AS movimientos, (SELECT count(*) FROM "InventoryItemImage")::int AS fotos_de_variantes;

-- 6. Transacciones abiertas con más de un minuto.
SELECT pid, state, (now() - xact_start)::text AS duracion FROM pg_stat_activity
 WHERE xact_start < now() - interval '1 minute' AND pid <> pg_backend_pid();

ROLLBACK;
