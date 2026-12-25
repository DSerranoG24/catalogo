-- SOLO LECTURA. Comprobación previa y posterior a la migración de F4-8 (valor estimado y quién recoge): 20261228100000_service_estimates.
-- Runbook: docs/despliegue-f4-8.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona ni textos del negocio: solo cuentas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos nuevos: 0 filas.
--   2. Requisitos: tablas = 3, autores = 46, regla_privacidad = true, con_f4_8 = false, sin_validar = 0.
--   3. Huella: anótala completa. Después de migrar debe ser idéntica si nadie trabajó en Servicio técnico ni vendió entre medias.
--   4. Registro de Prisma: A-1c (20261227100000_business_author) con aplicada = true y revertida = false; ninguna fila de F4-8.
--   5. Transacciones abiertas con más de un minuto: 0 filas. Con alguna, espera: la migración reintenta unos 20 s y se rinde.
--   6. No la ejecutes antes de migrar: la tabla todavía no existe y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 8 filas: 1 columna, 4 disparadores, 1 función, 1 regla y 1 tabla.  2 → autores = 47 y con_f4_8 = true; lo demás, igual.
--   3 → lo mismo que antes.  4 → también F4-8 con aplicada = true y revertida = false.  6 → todo en 0 hasta publicar el código.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name::text || '.' || column_name::text AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'service_orders' AND column_name = 'pickupName'
UNION ALL SELECT 'tabla', relname::text FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' AND relname = 'service_order_estimates'
UNION ALL SELECT 'función', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace AND proname = 'service_order_estimate_guard'
UNION ALL SELECT 'regla', conname::text FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND conname = 'service_orders_pickup_check'
UNION ALL SELECT 'disparador', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal AND t.tgname LIKE 'service\_order\_estimate\_%'
 ORDER BY 1, 2;

-- 2. Lo que necesita: las órdenes, los negocios y sus miembros, las llaves de autor de A-1c y la regla de privacidad que amplía.
SELECT (SELECT count(*) FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' AND relname IN ('service_orders', 'businesses', 'business_members')) AS tablas,
       (SELECT count(*) FROM pg_constraint WHERE contype = 'f' AND connamespace = current_schema()::regnamespace AND confrelid = to_regclass('business_members')) AS autores,
       (SELECT count(*) = 1 FROM pg_proc WHERE pronamespace = current_schema()::regnamespace AND proname = 'privacy_update_ok' AND prosrc LIKE '%supplier_returns%') AS regla_privacidad,
       (SELECT count(*) = 1 FROM pg_proc WHERE pronamespace = current_schema()::regnamespace AND proname = 'privacy_update_ok' AND prosrc LIKE '%service_order_estimates%') AS con_f4_8,
       (SELECT count(*) FROM pg_constraint WHERE contype = 'f' AND connamespace = current_schema()::regnamespace AND NOT convalidated) AS sin_validar;

-- 3. Huella: órdenes, dinero y existencias. La migración no la cambia.
SELECT (SELECT count(*) FROM service_orders) AS ordenes, (SELECT coalesce(sum(total), 0) FROM service_orders) AS total_ordenes, (SELECT coalesce(sum(version), 0) FROM service_orders) AS versiones,
       (SELECT count(*) FROM service_order_events) AS eventos, (SELECT count(*) FROM service_order_notes) AS notas, (SELECT count(*) FROM service_order_costs) AS costos,
       (SELECT count(*) FROM users) AS cuentas, (SELECT count(*) FROM businesses) AS negocios, (SELECT count(*) FROM business_members) AS miembros,
       (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas, (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS cobros,
       (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS saldos_clientes, (SELECT count(*) FROM customers) AS clientes,
       (SELECT coalesce(sum(stock + "damagedStock" + "atSupplierStock"), 0) FROM inventory_items) AS existencias, (SELECT count(*) FROM inventory_movements) AS movimientos;

-- 4. Registro de Prisma de las últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations WHERE migration_name >= '20261227100000_business_author' ORDER BY started_at;

-- 5. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 6. SOLO DESPUÉS de migrar: nadie tiene todavía un estimado. Crece cuando se publica la API de F4-8.
SELECT (SELECT count(*) FROM service_order_estimates) AS estimados, (SELECT count("pickupName") FROM service_orders) AS con_quien_recoge;

ROLLBACK;
