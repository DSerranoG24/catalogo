-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261217100000_service_charges (F4-5: entregar y cobrar las órdenes de
-- servicio). Runbook: docs/despliegue-f4-5.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F4-5: 0 filas.
--   2. Reglas que la migración reemplaza: 6 filas, todas con con_f4_5 = false.
--   3. Filas que revisan los CHECK nuevos: informativo.
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, cobró ni movió inventario entre medias.
--   5. Registro de Prisma: F4-2b (20261216200000_service_intake_changes) con aplicada = true y revertida = false; ninguna fila de F4-5.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--   7. No la ejecutes antes de migrar: sus columnas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 18 filas: 4 columnas, 1 valor de enum, 2 índices, 4 reglas, 5 funciones y 2 triggers.  2 → 6 filas, todas con con_f4_5 = true.
--   3 y 4 → lo mismo que antes.  5 → F4-2b y F4-5 con aplicada = true y revertida = false.  7 → 0 en las tres columnas.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name || '.' || column_name AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND ((table_name, column_name) IN (('SaleLine', 'serviceOrderId'), ('customer_credit_entries', 'serviceOrderId'), ('service_order_costs', 'installedAt'))
   OR (table_name = 'SaleLine' AND column_name = 'inventoryItemId' AND is_nullable = 'YES'))
UNION ALL SELECT 'enum', e.enumlabel::text FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
 WHERE t.typnamespace = current_schema()::regnamespace AND t.typname = 'CustomerCreditEntryKind' AND e.enumlabel = 'SERVICE_ADVANCE'
UNION ALL SELECT 'funcion', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
   AND proname IN ('customer_credit_reserved', 'sale_line_service_order', 'service_device_changes', 'service_device_changes_ok', 'service_order_device_history')
UNION ALL SELECT 'indice', indexname::text FROM pg_indexes WHERE schemaname = current_schema()
   AND indexname IN ('SaleLine_serviceOrderId_key', 'customer_credit_entries_serviceOrderId_ownerId_idx')
UNION ALL SELECT 'regla', conname::text FROM pg_constraint WHERE connamespace = current_schema()::regnamespace
   AND conname IN ('SaleLine_serviceOrderId_fkey', 'customer_credit_entries_serviceOrderId_ownerId_fkey', 'SaleLine_service_order_check', 'service_order_costs_installed_check')
UNION ALL SELECT 'trigger', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal AND t.tgname IN ('sale_line_service_order', 'service_order_device_history')
 ORDER BY 1, 2;

-- 2. Reglas que la migración reemplaza: 2 CHECK y 4 funciones (antes: con_f4_5 = false en las 6).
SELECT 'check' AS tipo, conname::text AS nombre, pg_get_constraintdef(oid) ~ 'SERVICE_ADVANCE|DEVICE_CORRECTED' AS con_f4_5 FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname IN ('customer_credit_entries_kind_check', 'service_order_events_valid_check')
UNION ALL SELECT 'funcion', proname::text, prosrc ~ 'SERVICE_ADVANCE|DEVICE_CORRECTED|installedAt' FROM pg_proc
 WHERE pronamespace = current_schema()::regnamespace AND proname IN ('customer_credit_entry_insert_guard', 'customer_credit_balance_trigger', 'service_order_event_guard', 'service_order_cost_guard')
 ORDER BY 1, 2;

-- 3. Filas que revisan los CHECK nuevos y reemplazados.
SELECT (SELECT count(*) FROM "SaleLine") AS lineas_de_venta, (SELECT count(*) FROM customer_credit_entries) AS movimientos_de_saldo,
       (SELECT count(*) FROM service_order_events) AS eventos_de_ordenes, (SELECT count(*) FROM service_order_costs) AS costos_de_ordenes;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas,
       (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS libro_pagos, (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS libro_saldos,
       (SELECT coalesce(sum(amount), 0) FROM expenses WHERE status = 'CONFIRMED') AS gastos,
       (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS existencias, (SELECT coalesce(sum(quantity), 0) FROM inventory_movements) AS unidades_movidas,
       (SELECT count(*) FROM service_orders) AS ordenes, (SELECT count(*) FROM customers) AS clientes;

-- 5. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261216200000_service_intake_changes', '20261217100000_service_charges')
 ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar (siempre 0): órdenes entregadas con valor y sin venta, líneas sin artículo ni orden, y clientes con menos saldo a
-- favor que sus anticipos reservados.
SELECT (SELECT count(*) FROM service_orders o WHERE o.status = 'DELIVERED' AND o.total > 0 AND NOT EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."serviceOrderId" = o.id)) AS entregadas_sin_venta,
       (SELECT count(*) FROM "SaleLine" WHERE ("inventoryItemId" IS NULL) = ("serviceOrderId" IS NULL)) AS lineas_mal_enlazadas,
       (SELECT count(*) FROM (SELECT c."customerId", sum(CASE WHEN c.kind::text IN ('FROM_SALE', 'SERVICE_ADVANCE') THEN c.amount WHEN c.kind::text IN ('USED', 'REFUND') THEN -c.amount
           WHEN o.kind::text IN ('FROM_SALE', 'SERVICE_ADVANCE') THEN -c.amount ELSE c.amount END) AS saldo
         FROM customer_credit_entries c LEFT JOIN customer_credit_entries o ON o.id = c."reversesEntryId" GROUP BY 1) b WHERE b.saldo < customer_credit_reserved(b."customerId")) AS saldos_bajo_lo_reservado;

ROLLBACK;
