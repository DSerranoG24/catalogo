-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261216200000_service_intake_changes (F4-2b: corregir la recepción y borrar la
-- contraseña de una orden de servicio). Runbook: docs/despliegue-f4-2b.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F4-2b: 0 filas.
--   2. Reglas que la migración reemplaza: 3 filas, todas con con_f4_2b = false.
--   3. Filas de Servicio técnico: informativo (el CHECK recreado revisa los eventos).
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, cobró ni movió inventario entre medias.
--   5. Registro de Prisma: F4-1 (20261215100000_service_orders) con aplicada = true y revertida = false; ninguna fila de F4-2b.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--   7. No la ejecutes antes de migrar: su columna todavía no existe y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 8 filas: 1 columna, 5 funciones y 2 triggers.  2 → 3 filas, todas con con_f4_2b = true.  3 y 4 → lo mismo que antes.
--   5 → F4-1 y F4-2b con aplicada = true y revertida = false.  7 → correcciones_con_valores = 0.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name || '.' || column_name AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'service_order_events' AND column_name = 'changes'
UNION ALL SELECT 'funcion', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
   AND proname IN ('service_intake_changes', 'service_intake_changes_ok', 'service_order_intake_history', 'service_order_unlock_history', 'privacy_service_changes')
UNION ALL SELECT 'trigger', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal AND t.tgname IN ('service_order_intake_history', 'service_order_unlock_history')
 ORDER BY 1, 2;

-- 2. Reglas que la migración reemplaza: 1 CHECK y 2 funciones (antes: con_f4_2b = false en las 3).
SELECT 'check' AS tipo, conname::text AS nombre, pg_get_constraintdef(oid) ~ 'INTAKE_EDITED' AS con_f4_2b FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname = 'service_order_events_valid_check'
UNION ALL SELECT 'funcion', proname::text, prosrc ~ 'INTAKE_EDITED|privacy_service_changes' FROM pg_proc
 WHERE pronamespace = current_schema()::regnamespace AND proname IN ('privacy_update_ok', 'service_order_event_guard')
 ORDER BY 1, 2;

-- 3. Filas de Servicio técnico.
SELECT (SELECT count(*) FROM service_orders) AS ordenes, (SELECT count(*) FROM service_order_events) AS eventos,
       (SELECT count(*) FROM service_orders WHERE "unlockSecret" IS NOT NULL) AS ordenes_con_contrasena;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas,
       (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS libro_pagos, (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS libro_saldos,
       (SELECT coalesce(sum(amount), 0) FROM expenses WHERE status = 'CONFIRMED') AS gastos,
       (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS existencias, (SELECT coalesce(sum(quantity), 0) FROM inventory_movements) AS unidades_movidas,
       (SELECT count(*) FROM inventory_units) AS unidades, (SELECT count(*) FROM warranty_claims) AS reclamos, (SELECT count(*) FROM customers) AS clientes;

-- 5. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261215100000_service_orders', '20261216200000_service_intake_changes')
 ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar: correcciones que conserven valores en cuentas cerradas o en órdenes de clientes anonimizados (siempre 0).
SELECT count(*) AS correcciones_con_valores
  FROM service_order_events e JOIN service_orders o ON o.id = e."orderId" JOIN users u ON u.id = e."ownerId" LEFT JOIN customers c ON c.id = o."customerId"
 WHERE e.changes IS NOT NULL AND (u."closedAt" IS NOT NULL OR c."anonymizedAt" IS NOT NULL) AND e.changes <> privacy_service_changes(e.changes);

ROLLBACK;
