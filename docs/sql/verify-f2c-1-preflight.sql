-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261222100000_purchases (F2c-1: esquema de Compras y proveedores, su
-- privacidad y el costo de las entradas del libro de movimientos). Runbook: docs/despliegue-f2c-1.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F2c-1: 0 filas.
--   2. Reglas que la migración amplía: 7 filas, todas con con_f2c_1 = false.
--   3. Filas que los CHECK recreados vuelven a revisar: informativo (cuanto más pequeñas, más corta la migración).
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, compró, cobró ni movió inventario entre medias.
--   5. Registro de Prisma: I-12 (20261219100000_inventory_item_archive) con aplicada = true y revertida = false; ninguna fila de F2c-1.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--   7. No la ejecutes antes de migrar: sus tablas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 58 filas: 4 columnas, 2 enums, 13 funciones, 2 reglas, 9 tablas y 28 triggers.  2 → 7 filas, todas con con_f2c_1 = true.
--   3 y 4 → lo mismo que antes.  5 → I-12 y F2c-1 con aplicada = true y revertida = false.  7 → todo en 0.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name || '.' || column_name AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'inventory_movements' AND column_name IN ('unitCost', 'costTotal', 'purchaseId', 'purchaseLineId')
UNION ALL SELECT 'tabla', table_name FROM information_schema.tables WHERE table_schema = current_schema()
   AND table_name IN ('suppliers', 'supplier_items', 'purchases', 'purchase_lines', 'purchase_line_units', 'supplier_opening_debts', 'supplier_payments',
     'supplier_payment_allocations', 'purchase_operations')
UNION ALL SELECT 'enum', typname::text FROM pg_type WHERE typnamespace = current_schema()::regnamespace AND typtype = 'e' AND typname IN ('PurchaseStatus', 'SupplierItemSource')
UNION ALL SELECT 'funcion', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace AND (proname LIKE 'purchase\_%' OR proname LIKE 'supplier\_%')
UNION ALL SELECT 'regla', conname::text FROM pg_constraint WHERE connamespace = current_schema()::regnamespace
   AND conname IN ('inventory_movements_purchase_check', 'inventory_movements_cost_check')
UNION ALL SELECT 'trigger', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal
   AND (t.tgname LIKE 'purchase%' OR t.tgname LIKE 'supplier%' OR t.tgname = 'inventory_movement_purchase_consistency')
 ORDER BY 1, 2;

-- 2. Reglas que la migración amplía: 4 CHECK y 3 funciones (antes: con_f2c_1 = false en las 7).
SELECT 'check' AS tipo, conname::text AS nombre, pg_get_constraintdef(oid) ~ 'PURCHASE' AS con_f2c_1 FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace
   AND conname IN ('inventory_movements_origin_check', 'inventory_movements_batch_check', 'inventory_movements_bucket_check', 'inventory_unit_events_valid_check')
UNION ALL SELECT 'funcion', proname::text, prosrc ~ 'PURCHASE_VOIDED|supplier_payments|purchase_operations' FROM pg_proc
 WHERE pronamespace = current_schema()::regnamespace AND proname IN ('inventory_unit_event_guard', 'privacy_update_ok', 'privacy_delete_ok')
 ORDER BY 1, 2;

-- 3. Filas de las tablas cuyos CHECK se recrean o reciben columnas nuevas.
SELECT (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT count(*) FROM inventory_unit_events) AS eventos_de_unidades;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT count(*) FROM inventory_items) AS variantes, (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS disponibles,
       (SELECT coalesce(sum("damagedStock"), 0) FROM inventory_items) AS averiadas, (SELECT coalesce(sum("atSupplierStock"), 0) FROM inventory_items) AS en_proveedor,
       (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT coalesce(sum(delta), 0) FROM inventory_movements) AS unidades_movidas,
       (SELECT count("referenceUnitCost") FROM item_commercial_terms) AS con_costo, (SELECT coalesce(sum("referenceUnitCost"), 0) FROM item_commercial_terms) AS suma_costos,
       (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas,
       (SELECT coalesce(sum(amount), 0) FROM expenses WHERE status = 'CONFIRMED') AS gastos, (SELECT count(*) FROM inventory_units) AS equipos,
       (SELECT count(*) FROM customers) AS clientes;

-- 5. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261219100000_inventory_item_archive', '20261222100000_purchases')
 ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar: las tablas nuevas vacías y ningún movimiento con costo o con compra (0 hasta F2c-2), y ningún dato de un
-- proveedor en una cuenta cerrada (sirve desde F2c-2).
SELECT (SELECT count(*) FROM suppliers) AS proveedores, (SELECT count(*) FROM purchases) AS compras, (SELECT count(*) FROM purchase_lines) AS lineas,
       (SELECT count(*) FROM supplier_payments) AS abonos, (SELECT count(*) FROM supplier_opening_debts) AS deudas_iniciales,
       (SELECT count(*) FROM purchase_operations) AS recibos,
       (SELECT count(*) FROM inventory_movements WHERE "unitCost" IS NOT NULL OR "purchaseId" IS NOT NULL) AS movimientos_con_costo,
       (SELECT count(*) FROM suppliers s JOIN users c ON c.id = s."ownerId" AND c."closedAt" IS NOT NULL WHERE s.name NOT LIKE 'ANON-%' OR s.phone IS NOT NULL OR s.note IS NOT NULL) AS proveedores_en_cuentas_cerradas;

ROLLBACK;
