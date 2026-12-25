-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261209100000_store_operations (Catálogo, C-7b).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run). Ninguna consulta muestra el contenido de un recibo: solo cuentas y huellas.
--
-- Esperado ANTES de aplicar:
--   1. Recibos de la tienda en compatibility_operations, por tipo: informativo. Anota cada fila. con_nombre y con_whatsapp dicen
--      cuántos guardan esos datos (los de crear y publicar anteriores a C-7, y los de categorías, que guardan sus nombres).
--      de_cuentas_cerradas: se borran sin copiarse (el cierre de esas cuentas ya terminó).
--   2. Recibos de la tienda que la migración no sabría limpiar: 0. Con más de 0, la migración fallaría completa: avisa antes de seguir.
--   3. Recibos de la tienda con eventos de compatibilidad: 0. Con más de 0, el borrado fallaría completo.
--   4. Huella de los recibos de Inventario y Garantías: informativo. Anótala: después debe ser idéntica si nadie usó Inventario
--      ni Garantías entre medias (si alguien lo hizo, solo crecen recibos y la cuenta sube).
--   5. Objetos nuevos: 0 filas.
--   6. Registro de Prisma: C-2 (20261207100000_catalog_block_schema) con aplicada = true y revertida = false; ninguna fila de C-7b.
--   7. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar, antes de publicar el código:
--   1 → 0 filas. 2 y 3 → 0.
--   4 → la misma huella.
--   5 → 7 filas: la tabla, 2 reglas, 2 funciones y 2 triggers.
--   6 → C-2 y C-7b con aplicada = true y revertida = false.
--   1b, 4b y 5b (quita los --) → ver cada una.

BEGIN TRANSACTION READ ONLY;

-- 1. Recibos de la tienda que siguen en compatibility_operations, por tipo, y cuántos guardan nombre, WhatsApp u otros datos.
SELECT "resourceKind" AS tipo, count(*) AS recibos,
       count(*) FILTER (WHERE jsonb_path_exists("responseSnapshot", 'lax $.**.name') OR jsonb_path_exists("responseSnapshot", 'lax $.**.businessName')) AS con_nombre,
       count(*) FILTER (WHERE jsonb_path_exists("responseSnapshot", 'lax $.**.whatsappPhone')) AS con_whatsapp,
       count(*) FILTER (WHERE jsonb_path_exists("responseSnapshot", 'lax $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(phone|email|address|nit|businessHours|quotationTerms|description)$")')) AS con_otros_datos,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = "ownerId" AND u."closedAt" IS NOT NULL)) AS de_cuentas_cerradas
  FROM compatibility_operations
 WHERE "resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO')
 GROUP BY "resourceKind" ORDER BY 1;

-- 2. Recibos de la tienda que la migración no sabría limpiar (debe dar 0): lo que quedaría no cumple la regla de store_operations.
SELECT count(*) AS no_se_pueden_limpiar FROM (
  SELECT CASE o."resourceKind"
    WHEN 'CATALOG_DELETE' THEN jsonb_build_object('products', s->'products', 'photos', s->'photos', 'categories', s->'categories', 'banners', s->'banners',
      'reviews', s->'reviews', 'orders', s->'orders', 'files', s->'files')
    WHEN 'STORE_CREATE' THEN jsonb_build_object('storeId', coalesce(s->'storeId', s->'store'->'id'))
    WHEN 'STORE_PUBLICATION' THEN jsonb_build_object('published', coalesce(s->'published', s->'store'->'published'))
    WHEN 'STORE_FEATURED' THEN jsonb_build_object('productId', s->'productId', 'featured', s->'featured', 'count', s->'count')
    WHEN 'STORE_CATEGORIES' THEN jsonb_build_object('count', CASE WHEN jsonb_typeof(s->'categories') = 'array' THEN to_jsonb(jsonb_array_length(s->'categories')) END)
    ELSE jsonb_build_object('version', s->'version')
  END AS result, o."requestHash"
  FROM compatibility_operations o CROSS JOIN LATERAL (SELECT o."responseSnapshot" AS s) r
  WHERE o."resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO')
) x
WHERE NOT ("requestHash" ~ '^[a-f0-9]{64}$' AND NOT jsonb_path_exists(result, 'strict $.keyvalue() ? (!(@.value.type() == "number" || @.value.type() == "boolean" || (@.key like_regex "Id$" && @.value.type() == "string" && @.value like_regex "^[A-Za-z0-9_-]{1,64}$")))'));

-- 3. Recibos de la tienda con eventos de compatibilidad (debe dar 0).
SELECT count(*) AS con_eventos FROM compatibility_events e JOIN compatibility_operations o ON o."ownerId" = e."ownerId" AND o."operationId" = e."operationId"
 WHERE o."resourceKind" IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO');

-- 4. Huella de los recibos de Inventario y Garantías (anótala: después debe ser idéntica). Es un resumen md5, no el contenido.
SELECT count(*) AS recibos, md5(coalesce(string_agg("ownerId" || '|' || "operationId" || '|' || "resourceKind" || '|' || "requestHash" || '|' || "responseSnapshot"::text || '|' || "createdAt"::text, ',' ORDER BY "ownerId", "operationId"), '')) AS huella,
       (SELECT count(*) FROM compatibility_events) AS eventos
  FROM compatibility_operations
 WHERE "resourceKind" NOT IN ('CATALOG_DELETE', 'STORE_CREATE', 'STORE_PUBLICATION', 'STORE_FEATURED', 'STORE_CATEGORIES', 'BUSINESS_PROFILE', 'BUSINESS_LOGO');

-- 5. Objetos nuevos (deben no existir antes).
SELECT 'tabla' AS clase, table_name::text AS nombre FROM information_schema.tables
 WHERE table_schema = current_schema() AND table_name = 'store_operations'
UNION ALL
SELECT 'regla', co.conname::text FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
 WHERE n.nspname = current_schema() AND co.conname IN ('store_operations_valid', 'store_operations_ownerId_fkey')
UNION ALL
SELECT 'funcion', p.proname::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname IN ('store_operation_guard', 'compatibility_operations_no_store_receipts')
UNION ALL
SELECT 'trigger', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND t.tgname IN ('store_operation_guard', 'compatibility_operations_no_store_receipts')
 ORDER BY 1, 2;

-- 6. Registro de Prisma de C-2 y C-7b.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261207100000_catalog_block_schema', '20261209100000_store_operations')
 ORDER BY started_at;

-- 1b. SOLO DESPUÉS de aplicar (quita los --). Por tipo: recibos de 1 menos de_cuentas_cerradas (más, si alguien usó la tienda entre medias), y 0 en las tres columnas de datos.
-- SELECT kind AS tipo, count(*) AS recibos,
--        count(*) FILTER (WHERE jsonb_path_exists(result, 'lax $.**.name') OR jsonb_path_exists(result, 'lax $.**.businessName')) AS con_nombre,
--        count(*) FILTER (WHERE jsonb_path_exists(result, 'lax $.**.whatsappPhone')) AS con_whatsapp,
--        count(*) FILTER (WHERE jsonb_typeof(result) <> 'object' OR jsonb_path_exists(result, 'strict $.keyvalue() ? (@.value.type() == "string" && !(@.key like_regex "Id$"))')) AS con_otros_datos
--   FROM store_operations GROUP BY kind ORDER BY 1;

-- 4b. SOLO DESPUÉS de aplicar (quita los --). La protección de compatibility_operations sigue activa: 1 fila, activo = 'O'.
-- SELECT t.tgname::text AS trigger, t.tgenabled::text AS activo FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
--  WHERE n.nspname = current_schema() AND c.relname = 'compatibility_operations' AND t.tgname = 'compatibility_receipt_immutable';

-- 5b. SOLO DESPUÉS de aplicar (quita los --). Recibos de cuentas cerradas: 0, salvo una cerrada después de migrar cuyo cierre no ha terminado (los borra al terminar).
-- SELECT count(*) AS en_cuentas_cerradas FROM store_operations s JOIN users u ON u.id = s."ownerId" WHERE u."closedAt" IS NOT NULL;

-- 7. Transacciones abiertas con más de un minuto (idealmente 0 filas).
SELECT pid, state, (now() - xact_start)::text AS duracion, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid()
 ORDER BY duracion DESC;

ROLLBACK;
