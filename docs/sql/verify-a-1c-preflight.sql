-- SOLO LECTURA. Comprobación previa y posterior a la migración de A-1c (quién hizo cada cosa): 20261227100000_business_author.
-- Runbook: docs/despliegue-a-1c.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona ni textos del negocio: solo cuentas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos nuevos: 0 filas.
--   2. Requisitos: tablas = 22, miembros = true, autores = 23, sin_validar = 0.
--   3. Huella: anótala completa. Después de migrar debe ser idéntica si nadie vendió ni editó entre medias.
--   4. Registro de Prisma: las cinco de A-1a con aplicada = true y revertida = false; ninguna fila de A-1c.
--   5. Transacciones abiertas con más de un minuto: 0 filas. Con alguna, espera: la migración reintenta unos 20 s y se rinde.
--   6. No la ejecutes antes de migrar: la columna todavía no existe y falla.
--
-- Esperado DESPUÉS de aplicar:
--   1 → 27 filas: 22 columnas, 2 disparadores, 2 funciones y 1 tabla.  2 → autores = 46; lo demás, igual.  3 → lo mismo que antes.
--   4 → también A-1c con aplicada = true y revertida = false.  6 → con_autor = 0 justo después de migrar, y actividad = 0.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, c.relname::text AS nombre FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
 WHERE c.relnamespace = current_schema()::regnamespace AND a.attname = 'actorId' AND NOT a.attisdropped AND pg_get_expr(d.adbin, d.adrelid) LIKE '%app_actor_id()'
UNION ALL SELECT 'tabla', relname::text FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' AND relname = 'business_activity'
UNION ALL SELECT 'función', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace AND proname IN ('app_actor_id', 'business_activity_guard')
UNION ALL SELECT 'disparador', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal AND t.tgname IN ('business_activity_guard', 'business_activity_no_truncate')
 ORDER BY 1, 2;

-- 2. Lo que necesita: las 22 tablas, los miembros de A-1a y sus 23 llaves de autor.
SELECT (SELECT count(*) FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' AND relname IN ('Sale', 'SaleOperation', 'SaleReturn', 'sale_payment_entries', 'sale_money_operations',
         'customer_credit_entries', 'customer_receipts', 'customer_opening_debts', 'receivable_due_date_changes', 'order_customer_operations', 'expenses', 'expense_operations', 'expense_events', 'scheduled_expense_payments',
         'recurring_expense_templates', 'purchase_operations', 'supplier_payments', 'supplier_opening_debts', 'supplier_credit_entries', 'store_operations', 'compatibility_operations', 'inventory_batches')) AS tablas,
       to_regclass('business_members') IS NOT NULL AS miembros,
       (SELECT count(*) FROM pg_constraint WHERE contype = 'f' AND connamespace = current_schema()::regnamespace AND confrelid = to_regclass('business_members')) AS autores,
       (SELECT count(*) FROM pg_constraint WHERE contype = 'f' AND connamespace = current_schema()::regnamespace AND NOT convalidated) AS sin_validar;

-- 3. Huella: cuentas, dinero y existencias. La migración no la cambia.
SELECT (SELECT count(*) FROM users) AS cuentas, (SELECT count(*) FROM businesses) AS negocios, (SELECT count(*) FROM business_members) AS miembros,
       (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas, (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS cobros,
       (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS saldos_clientes, (SELECT coalesce(sum(amount), 0) FROM customer_receipts) AS abonos, (SELECT count(*) FROM customers) AS clientes,
       (SELECT count(*) FROM inventory_items) AS variantes, (SELECT coalesce(sum(stock + "damagedStock" + "atSupplierStock"), 0) FROM inventory_items) AS existencias, (SELECT count(*) FROM inventory_movements) AS movimientos,
       (SELECT count(*) FROM purchases) AS compras, (SELECT coalesce(sum(total), 0) FROM purchases) AS total_compras, (SELECT coalesce(sum(amount), 0) FROM supplier_payments) AS pagos_proveedores,
       (SELECT coalesce(sum(amount), 0) FROM expenses) AS gastos, (SELECT count(*) FROM service_orders) AS ordenes, (SELECT count(*) FROM orders) AS pedidos,
       (SELECT count(*) FROM compatibility_operations) + (SELECT count(*) FROM store_operations) + (SELECT count(*) FROM expense_operations) + (SELECT count(*) FROM purchase_operations)
         + (SELECT count(*) FROM sale_money_operations) + (SELECT count(*) FROM "SaleOperation") AS recibos;

-- 4. Registro de Prisma de las últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations WHERE migration_name >= '20261226100000_businesses' ORDER BY started_at;

-- 5. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 6. SOLO DESPUÉS de migrar: lo anterior queda sin autor (lo hizo el dueño). Crece cuando se publica la API de A-1c.
SELECT (SELECT count("actorId") FROM "Sale") + (SELECT count("actorId") FROM sale_payment_entries) + (SELECT count("actorId") FROM expenses)
         + (SELECT count("actorId") FROM supplier_payments) + (SELECT count("actorId") FROM compatibility_operations) AS con_autor,
       (SELECT count(*) FROM business_activity) AS actividad;

ROLLBACK;
