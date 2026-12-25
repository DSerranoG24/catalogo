-- SOLO LECTURA. Comprobación previa a la migración 20261206100000_sale_line_discount_reason (Ventas, V-1: precio rebajado con motivo).
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y
-- termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- Esperado ANTES de aplicar:
--   1. Objetos nuevos (las dos CHECK de la línea): 0 filas.
--   2. Columnas nuevas "SaleLine"."discountReason" y "discountReasonCode": 0 filas.
--   3. Registro de Prisma: I-7 (20261205100000_service_lines) con aplicada = true y revertida = false; ninguna fila de V-1.
--   4. Descuentos guardados: informativo. Son las líneas con rebaja de la API publicada; se quedan sin motivo (la base no lo exige).
--      lineas_descuento_mayor_que_precio debe ser 0 (la CHECK de 20261124100000 ya lo impide).
--   5. Volumen: informativo (anota lineas_de_venta).
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 2 filas (SaleLine_discount_reason_check y SaleLine_discount_reason_code_check).
--   2 → 2 filas.
--   3 → I-7 y V-1 con aplicada = true y revertida = false.
--   4 → las mismas cifras que antes (la migración no reescribe filas).
--   4b (quita los --) → lineas_con_motivo = 0 justo después de migrar; crece con cada rebaja que guarde la API nueva.
--   5 → las mismas cifras que antes.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos nuevos (deben no existir antes).
SELECT 'constraint' AS clase, co.conname AS nombre FROM pg_constraint co JOIN pg_namespace n ON n.oid = co.connamespace
 WHERE n.nspname = current_schema() AND co.conname IN ('SaleLine_discount_reason_check', 'SaleLine_discount_reason_code_check')
 ORDER BY co.conname;

-- 2. Columnas nuevas (deben no existir antes).
SELECT table_name AS tabla, column_name AS columna FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'SaleLine' AND column_name IN ('discountReason', 'discountReasonCode')
 ORDER BY column_name;

-- 3. Registro de Prisma de I-7 y V-1.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida
  FROM _prisma_migrations
 WHERE migration_name IN ('20261205100000_service_lines', '20261206100000_sale_line_discount_reason')
 ORDER BY started_at;

-- 4. Descuentos guardados (informativo, antes y después).
SELECT count(*) FILTER (WHERE "unitDiscount" > 0) AS lineas_con_descuento,
       count(*) FILTER (WHERE "unitDiscount" > "unitPrice") AS lineas_descuento_mayor_que_precio
  FROM "SaleLine";

-- 4b. SOLO DESPUÉS de aplicar (quita los --).
-- SELECT count(*) FILTER (WHERE "discountReason" IS NOT NULL) AS lineas_con_motivo FROM "SaleLine";

-- 5. Volumen (informativo).
SELECT (SELECT count(*) FROM "Sale") AS ventas, (SELECT count(*) FROM "SaleLine") AS lineas_de_venta;

-- 6. Transacciones abiertas con más de un minuto (idealmente 0 filas).
SELECT pid, state, (now() - xact_start)::text AS duracion, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid()
 ORDER BY duracion DESC;

ROLLBACK;
