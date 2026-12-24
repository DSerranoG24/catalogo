-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261225100000_store_brand (M-1: tienda con marca propia y plantilla
-- «Tecnología Pro»). Runbook: docs/despliegue-m-1.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona ni textos del negocio: solo cuentas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de M-1: 0 filas.
--   2. Regla de los recibos de la tienda: 1 fila, con validada = true y con_marca = false.
--   3. Huella: anótala. Después de migrar debe ser idéntica si nadie cambió su tienda entre medias.
--   4. Registro de Prisma: F2c-7 con aplicada = true y revertida = false; ninguna fila de M-1.
--   5. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por el bloqueo.
--   6. No la ejecutes antes de migrar: las columnas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 4 filas: 3 columnas y 1 regla.  2 → con_marca = true.  3 → lo mismo que antes.
--   4 → las dos con aplicada = true y revertida = false.  6 → todo en 0 hasta que alguien use la plantilla nueva.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name::text || '.' || column_name::text AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'catalogs' AND column_name IN ('designTemplate', 'brand', 'brandVersion')
UNION ALL SELECT 'regla', conname::text FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname = 'catalogs_brand_check'
 ORDER BY 1, 2;

-- 2. Regla que la migración amplía para admitir un recibo más (antes: con_marca = false; después: true).
SELECT conname::text AS regla, convalidated AS validada, pg_get_constraintdef(oid) LIKE '%STORE_BRAND%' AS con_marca FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname = 'store_operations_valid';

-- 3. Huella de las tiendas y sus recibos. La migración no las cambia.
SELECT (SELECT count(*) FROM catalogs) AS tiendas, (SELECT count(*) FROM catalogs WHERE active AND "archivedAt" IS NULL) AS publicadas,
       (SELECT count(DISTINCT template) FROM catalogs) AS plantillas_en_uso, (SELECT count(*) FROM catalog_banners) AS banners, (SELECT count(*) FROM store_operations) AS recibos;

-- 4. Registro de Prisma de las últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261224100000_supplier_returns', '20261225100000_store_brand')
 ORDER BY started_at;

-- 5. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 6. SOLO DESPUÉS de migrar: tiendas con la plantilla nueva y con marca guardada.
SELECT (SELECT count(*) FROM catalogs WHERE "designTemplate" IS NOT NULL) AS con_plantilla_nueva, (SELECT count(*) FROM catalogs WHERE brand IS NOT NULL) AS con_marca;

ROLLBACK;
