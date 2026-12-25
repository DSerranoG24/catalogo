-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261218100000_service_products_colleague (F4-6: productos en la orden, colega,
-- garantías, recordatorios y abandono). Runbook: docs/despliegue-f4-6.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F4-6: 0 filas.
--   2. Reglas que la migración reemplaza: 9 filas, todas con con_f4_6 = false.
--   3. Filas que revisan las reglas nuevas: garantias_repetidas y colegas_repetidos en 0; lo demás es informativo.
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, cobró ni movió inventario entre medias.
--   5. Registro de Prisma: F4-5 (20261217100000_service_charges) con aplicada = true y revertida = false; ninguna fila de F4-6.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--   7. No la ejecutes antes de migrar: sus columnas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 22 filas: 9 columnas, 4 valores de enum, 3 índices, 2 reglas, 2 funciones y 2 triggers.  2 → 9 filas, todas con con_f4_6 = true.
--   3 y 4 → lo mismo que antes.  5 → F4-5 y F4-6 con aplicada = true y revertida = false.  7 → 0 en las cuatro columnas.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name || '.' || column_name AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND ((table_name = 'SaleLine' AND column_name = 'serviceCostId')
   OR (table_name = 'service_order_costs' AND column_name IN ('billing', 'unitPrice', 'unitDiscount', 'discountReason', 'discountReasonCode', 'offerApplied', 'termsVersion', 'colleagueNote')))
UNION ALL SELECT 'enum', t.typname || '.' || e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
 WHERE t.typnamespace = current_schema()::regnamespace AND (t.typname = 'ServiceBilling' OR (t.typname = 'ServiceCostKind' AND e.enumlabel = 'PRODUCT') OR (t.typname = 'InventoryUnitStatus' AND e.enumlabel = 'IN_SERVICE'))
UNION ALL SELECT 'funcion', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace AND proname IN ('sale_line_service_product', 'service_order_products_charged')
UNION ALL SELECT 'indice', indexname::text FROM pg_indexes WHERE schemaname = current_schema()
   AND indexname IN ('SaleLine_serviceCostId_key', 'service_orders_open_origin_key', 'service_order_costs_open_colleague_key')
UNION ALL SELECT 'regla', conname::text FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND conname IN ('SaleLine_serviceCostId_fkey', 'SaleLine_service_cost_check')
UNION ALL SELECT 'trigger', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal AND t.tgname IN ('sale_line_service_product', 'service_order_products_charged')
 ORDER BY 1, 2;

-- 2. Reglas que la migración reemplaza: 3 CHECK y 6 funciones (antes: con_f4_6 = false en las 9).
SELECT 'check' AS tipo, conname::text AS nombre, pg_get_constraintdef(oid) ~ 'PRODUCT' AS con_f4_6 FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname IN ('service_order_costs_valid_check', 'service_order_costs_installed_check', 'service_order_events_valid_check')
UNION ALL SELECT 'funcion', proname::text, prosrc ~ 'PRODUCT|IN_SERVICE|CHARGED|colleagueNote' FROM pg_proc
 WHERE pronamespace = current_schema()::regnamespace AND proname IN ('service_order_event_guard', 'service_order_cost_guard', 'service_order_stock_check', 'inventory_unit_event_guard', 'sale_line_service_order', 'privacy_update_ok')
 ORDER BY 1, 2;

-- 3. Filas que revisan las reglas nuevas. Las dos primeras columnas deben dar 0: con otra cifra, los índices únicos no se pueden crear.
SELECT (SELECT count(*) FROM (SELECT 1 FROM service_orders WHERE "originOrderId" IS NOT NULL AND type = 'WARRANTY' AND status NOT IN ('DELIVERED', 'ABANDONED', 'CANCELLED') GROUP BY "originOrderId" HAVING count(*) > 1) r) AS garantias_repetidas,
       (SELECT count(*) FROM (SELECT 1 FROM service_order_costs WHERE kind = 'COLLEAGUE' AND "sentAt" IS NOT NULL AND "returnedAt" IS NULL GROUP BY "orderId" HAVING count(*) > 1) r) AS colegas_repetidos,
       (SELECT count(*) FROM "SaleLine") AS lineas_de_venta, (SELECT count(*) FROM service_order_events) AS eventos_de_ordenes, (SELECT count(*) FROM service_order_costs) AS costos_de_ordenes;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas,
       (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS libro_pagos, (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS libro_saldos,
       (SELECT coalesce(sum(amount), 0) FROM expenses WHERE status = 'CONFIRMED') AS gastos,
       (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS existencias, (SELECT count(*) FROM inventory_units) AS equipos, (SELECT coalesce(sum(quantity), 0) FROM inventory_movements) AS unidades_movidas,
       (SELECT count(*) FROM service_orders) AS ordenes, (SELECT count(*) FROM customers) AS clientes;

-- 5. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261217100000_service_charges', '20261218100000_service_products_colleague')
 ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar (siempre 0): productos por cobrar de órdenes entregadas sin su línea de venta, reclamos en servicio técnico sin una
-- orden abierta, equipos en el taller sin su reclamo, y abandonados que pasaron a inventario sin su entrada.
SELECT (SELECT count(*) FROM service_order_costs c JOIN service_orders o ON o.id = c."orderId" WHERE c.billing = 'CHARGED' AND c."restockedAt" IS NULL AND o.status = 'DELIVERED'
          AND NOT EXISTS (SELECT 1 FROM "SaleLine" l WHERE l."serviceCostId" = c.id)) AS productos_sin_cobrar,
       (SELECT count(*) FROM warranty_claims w WHERE w.status = 'IN_SERVICE' AND NOT EXISTS (SELECT 1 FROM service_orders o WHERE o."warrantyClaimId" = w.id AND o.status NOT IN ('DELIVERED', 'ABANDONED', 'CANCELLED'))) AS reclamos_sin_orden,
       (SELECT count(*) FROM inventory_units u WHERE u.status = 'IN_SERVICE' AND NOT EXISTS (SELECT 1 FROM warranty_claims w WHERE w."unitId" = u.id AND w.status = 'IN_SERVICE')) AS equipos_sin_reclamo,
       (SELECT count(*) FROM service_orders o WHERE o."stockItemId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m."serviceOrderId" = o.id AND m."serviceOrderCostId" IS NULL)) AS abandonados_sin_entrada;

ROLLBACK;
