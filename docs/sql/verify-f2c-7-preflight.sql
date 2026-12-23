-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261224100000_supplier_returns (F2c-7: devoluciones al proveedor y saldo a
-- favor). Runbook: docs/despliegue-f2c-7.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos de F2c-7: 0 filas.
--   2. Reglas que se amplían: 5 filas, todas con con_devoluciones = false.
--   3. Filas que se revisan al ampliar las reglas: informativo.
--   4. Huella de cifras: anótala. Después de migrar debe ser idéntica si nadie vendió, compró ni movió inventario entre medias.
--   5. Registro de Prisma: F2c-1, F2c-2b y F2c-5b con aplicada = true y revertida = false; ninguna fila de F2c-7.
--   6. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por el bloqueo.
--   7. No la ejecutes antes de migrar: las tablas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 12 filas: 4 tablas, 3 tipos y 5 columnas.  2 → 5 filas, todas con con_devoluciones = true.
--   3 y 4 → lo mismo que antes.  5 → las cuatro con aplicada = true y revertida = false.  7 → todo en 0 hasta publicar el código.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name::text || '.' || column_name::text AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND ((table_name = 'inventory_movements' AND column_name IN ('supplierId', 'supplierReturnId', 'supplierReturnLineId'))
   OR (table_name = 'supplier_payments' AND column_name IN ('fromCredit', 'supplierReturnId')))
UNION ALL SELECT 'tabla', table_name::text FROM information_schema.tables
 WHERE table_schema = current_schema() AND table_name IN ('supplier_returns', 'supplier_return_lines', 'supplier_return_units', 'supplier_credit_entries')
UNION ALL SELECT 'tipo', typname::text FROM pg_type
 WHERE typnamespace = current_schema()::regnamespace AND typname IN ('SupplierReturnStatus', 'SupplierReturnSettlement', 'SupplierCreditKind')
 ORDER BY 1, 2;

-- 2. Reglas que la migración amplía para admitir una devolución (antes: con_devoluciones = false; después: true).
SELECT conname::text AS regla, convalidated AS validada, pg_get_constraintdef(oid) LIKE '%SUPPLIER_RETURN%' AS con_devoluciones FROM pg_constraint
 WHERE connamespace = current_schema()::regnamespace AND conname IN ('inventory_movements_origin_check', 'inventory_movements_batch_check', 'inventory_movements_bucket_check',
   'inventory_movements_cost_check', 'inventory_unit_events_valid_check')
 ORDER BY 1;

-- 3. Filas que se revisan al ampliar esas reglas.
SELECT (SELECT count(*) FROM inventory_movements) AS movimientos, (SELECT count(*) FROM inventory_unit_events) AS eventos_de_equipos, (SELECT count(*) FROM supplier_payments) AS abonos;

-- 4. Huella de cifras de todas las cuentas. La migración no las cambia.
SELECT (SELECT coalesce(sum(delta), 0) FROM inventory_movements) AS movido, (SELECT coalesce(sum("costTotal"), 0) FROM inventory_movements) AS costo_movido,
       (SELECT coalesce(sum(stock), 0) FROM inventory_items) AS disponibles, (SELECT coalesce(sum("atSupplierStock"), 0) FROM inventory_items) AS en_proveedor,
       (SELECT count(*) FROM purchases) AS compras, (SELECT coalesce(sum(total), 0) FROM purchases) AS comprado, (SELECT coalesce(sum(amount), 0) FROM supplier_payments) AS abonado,
       (SELECT coalesce(sum(amount), 0) FROM supplier_payment_allocations) AS repartido, (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS vendido;

-- 5. Registro de Prisma de las últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261222100000_purchases', '20261223100000_entry_average_cost', '20261223200000_release_voided_identity', '20261224100000_supplier_returns')
 ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar: devoluciones, su valor, el saldo a favor de todas las cuentas y saldos negativos (estos, siempre 0).
SELECT (SELECT count(*) FROM supplier_returns) AS devoluciones, (SELECT coalesce(sum(amount), 0) FROM supplier_returns WHERE status = 'REGISTERED') AS devuelto,
       (SELECT coalesce(sum(amount), 0) FROM supplier_credit_entries) AS saldo_a_favor,
       (SELECT count(*) FROM (SELECT 1 FROM supplier_credit_entries GROUP BY "ownerId", "supplierId" HAVING sum(amount) < 0) n) AS saldos_negativos;

ROLLBACK;
