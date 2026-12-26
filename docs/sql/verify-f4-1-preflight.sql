-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261215100000_service_orders (F4-1: esquema de Servicio técnico y su
-- privacidad). Runbook: docs/despliegue-f4-1.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F4-1: 0 filas.
--   2. Reglas que la migración amplía: 7 filas, todas con con_f4_1 = false.
--   3. Filas que los CHECK recreados vuelven a revisar: informativo (cuanto más pequeñas, más corta la migración).
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, cobró ni movió inventario entre medias.
--   5. Registro de Prisma: S-3 (20261211100000_privacy_cleanup) con aplicada = true y revertida = false; ninguna fila de F4-1.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--   7. No la ejecutes antes de migrar: sus tablas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 52 filas: 3 columnas, 5 enums, 15 funciones, 6 tablas y 23 triggers.  2 → 7 filas, todas con con_f4_1 = true.  3 y 4 → lo mismo que antes.
--   5 → S-3 y F4-1 con aplicada = true y revertida = false.  7 → todo en 0, salvo cuentas_cerradas.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name || '.' || column_name AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND (table_name, column_name) IN (('inventory_products', 'internalUse'), ('inventory_movements', 'serviceOrderId'), ('inventory_movements', 'serviceOrderCostId'))
UNION ALL SELECT 'tabla', table_name FROM information_schema.tables WHERE table_schema = current_schema()
   AND table_name IN ('service_settings', 'service_orders', 'service_order_events', 'service_order_notes', 'service_order_photos', 'service_order_costs')
UNION ALL SELECT 'enum', typname::text FROM pg_type WHERE typnamespace = current_schema()::regnamespace AND typtype = 'e'
   AND typname IN ('ServiceOrderType', 'ServiceOrderStatus', 'ServiceOrderOutcome', 'ServiceNoteVisibility', 'ServiceCostKind')
UNION ALL SELECT 'funcion', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
   AND (proname LIKE 'service\_%' OR proname = 'privacy_service_order_customer')
UNION ALL SELECT 'trigger', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal AND (t.tgname LIKE 'service\_%' OR t.tgname IN ('inventory_movement_service_stock', 'warranty_claim_service_order'))
 ORDER BY 1, 2;

-- 2. Reglas que la migración amplía: 5 CHECK y 2 funciones (antes: con_f4_1 = false en las 7).
SELECT 'check' AS tipo, conname::text AS nombre, pg_get_constraintdef(oid) ~ 'SERVICE_ORDER|SERVICE_REENTRY|SENT_TO_SERVICE' AS con_f4_1 FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace
   AND conname IN ('inventory_movements_origin_check', 'inventory_movements_batch_check', 'inventory_unit_events_valid_check', 'sale_line_units_valid_check', 'warranty_claim_events_valid_check')
UNION ALL SELECT 'funcion', proname::text, prosrc ~ 'service_orders|IN \(''OPEN'', ''IN_SERVICE''\)' FROM pg_proc
 WHERE pronamespace = current_schema()::regnamespace AND proname IN ('privacy_update_ok', 'warranty_claim_guard')
 ORDER BY 1, 2;

-- 3. Filas de las tablas cuyos CHECK se recrean.
SELECT (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT count(*) FROM inventory_products) AS referencias, (SELECT count(*) FROM inventory_unit_events) AS eventos_de_unidades,
       (SELECT count(*) FROM sale_line_units) AS unidades_vendidas, (SELECT count(*) FROM warranty_claim_events) AS eventos_de_reclamos,
       (SELECT count(*) FROM warranty_claims WHERE status = 'IN_SERVICE') AS reclamos_en_servicio;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas,
       (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS libro_pagos, (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS libro_saldos,
       (SELECT coalesce(sum(amount), 0) FROM expenses WHERE status = 'CONFIRMED') AS gastos,
       (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS existencias, (SELECT coalesce(sum(quantity), 0) FROM inventory_movements) AS unidades_movidas,
       (SELECT count(*) FROM inventory_units) AS unidades, (SELECT count(*) FROM warranty_claims) AS reclamos, (SELECT count(*) FROM customers) AS clientes;

-- 5. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261211100000_privacy_cleanup', '20261215100000_service_orders')
 ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar: datos de Servicio técnico que queden en cuentas cerradas (0 hasta que existan órdenes; sirve desde F4-2).
SELECT count(DISTINCT u.id) AS cuentas_cerradas,
       count(*) FILTER (WHERE o."customerNameSnapshot" <> 'Cliente anónimo' OR o."customerPhoneSnapshot" IS NOT NULL) AS ordenes_con_cliente,
       count(*) FILTER (WHERE o."deviceImei" !~ '^00[0-9]{14}$' OR o."deviceSerial" NOT LIKE 'ANON-%') AS ordenes_con_imei,
       count(*) FILTER (WHERE o."unlockSecret" IS NOT NULL) AS ordenes_con_contrasena,
       count(*) FILTER (WHERE o."reportedFault" NOT LIKE 'ANON-%' OR o."intakeNotes" NOT LIKE 'ANON-%' OR o."workDescription" NOT LIKE 'ANON-%' OR o."cancelReason" NOT LIKE 'ANON-%') AS ordenes_con_textos,
       (SELECT count(*) FROM service_order_notes n JOIN users c ON c.id = n."ownerId" AND c."closedAt" IS NOT NULL WHERE n.body NOT LIKE 'ANON-%') AS notas,
       (SELECT count(*) FROM service_order_photos f JOIN users c ON c.id = f."ownerId" AND c."closedAt" IS NOT NULL) AS fotos,
       (SELECT count(*) FROM service_order_costs g JOIN users c ON c.id = g."ownerId" AND c."closedAt" IS NOT NULL WHERE g."colleagueName" NOT LIKE 'ANON-%') AS colegas,
       (SELECT count(*) FROM service_settings a JOIN users c ON c.id = a."ownerId" AND c."closedAt" IS NOT NULL) AS ajustes
  FROM users u LEFT JOIN service_orders o ON o."ownerId" = u.id
 WHERE u."closedAt" IS NOT NULL;

ROLLBACK;
