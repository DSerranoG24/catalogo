-- SOLO LECTURA. Comprobación previa y posterior a la migración 20261211100000_privacy_cleanup (S-3: privacidad al cerrar una cuenta y
-- «Anonimizar cliente»). Runbook: docs/despliegue-s-3.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el
-- bloque y pulsa Run). Ninguna consulta muestra datos de una persona: solo cuentas, sumas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Triggers de inmutabilidad que la migración recrea: 18 filas, todas con con_excepcion = false; en operaciones, varias juntas
--      (por ejemplo «UPDATE, DELETE»), salvo scheduled_expense_payments_transition_guard, que ya era solo «UPDATE».
--   2. Objetos nuevos: 0 filas.
--   3. IMEI o seriales que ya tienen la forma de un código anónimo: informativo (esperado 0). No bloquea: si un código anónimo ya lo
--      tiene otra unidad del dueño, la limpieza prueba el siguiente (sondeo), así que nunca se atasca.
--   4. Cuentas cerradas y lo que la limpieza aún tiene que quitarles: informativo (anótalo). El trabajo de cierre las limpiará en
--      los minutos siguientes a publicar el código.
--   5. Huella de cifras: informativo. Anótala: después de migrar y después de la limpieza debe ser idéntica si nadie vendió, cobró
--      ni registró gastos entre medias.
--   6. Registro de Prisma: C-8b (20261210200000_drop_legacy_catalog) con aplicada = true y revertida = false; ninguna fila de S-3.
--   7. Transacciones abiertas con más de un minuto: idealmente 0 filas. La migración espera como máximo 5 s por cada bloqueo.
--
-- Esperado DESPUÉS de aplicar, antes de publicar el código:
--   1 → 18 filas, todas con operaciones = «UPDATE»; con_excepcion = true en 13 y false en los 5 de recibos y eventos
--       (sale_money_operations_append_only, expense_operations_immutable, expense_events_immutable, compatibility_receipt_immutable,
--       compatibility_event_immutable), cuya excepción va en su compañero _delete.
--   2 → 24 filas: la columna, la tabla, 16 funciones y 6 triggers nuevos de clientes y ventas (ver la lista al final de la consulta).
--   3 → 0.  4 → las mismas cifras.  5 → la misma huella.  6 → C-8b y S-3 con aplicada = true y revertida = false.
--
-- Esperado DESPUÉS de publicar el código y de unos minutos (la limpieza va en lotes cada 30 s):
--   4 → en cada cuenta cerrada, fase COMPLETE y todas las demás columnas en 0.  5 → la misma huella.

BEGIN TRANSACTION READ ONLY;

-- 1. Los triggers que la migración recrea con la excepción de privacidad: antes, uno por tabla para varias operaciones; después, el de
--    UPDATE conserva el nombre y lleva la excepción (salvo los de recibos, cuya excepción está en su trigger _delete).
SELECT c.relname AS tabla, t.tgname AS trigger_nombre,
       concat_ws(', ', CASE WHEN t.tgtype & 4 <> 0 THEN 'INSERT' END, CASE WHEN t.tgtype & 16 <> 0 THEN 'UPDATE' END, CASE WHEN t.tgtype & 8 <> 0 THEN 'DELETE' END) AS operaciones,
       t.tgqual IS NOT NULL AS con_excepcion
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace
   AND t.tgname IN ('sale_payment_entries_append_only', 'customer_credit_entries_append_only', 'customer_receipts_append_only',
                    'receivable_due_date_changes_append_only', 'sale_money_operations_append_only', 'customer_opening_debt_guard',
                    'warranty_claim_guard', 'warranty_claim_event_guard', 'inventory_unit_guard', 'inventory_unit_event_guard', 'sale_line_unit_guard',
                    'inventory_immutable_movement', 'expenses_transition_guard', 'scheduled_expense_payments_transition_guard', 'expense_operations_immutable',
                    'expense_events_immutable', 'compatibility_receipt_immutable', 'compatibility_event_immutable')
 ORDER BY 1, 2;

-- 2. Objetos que crea la migración (antes: 0 filas).
SELECT 'columna' AS tipo, table_name || '.' || column_name AS nombre FROM information_schema.columns
 WHERE table_schema = current_schema() AND table_name = 'customers' AND column_name = 'anonymizedAt'
UNION ALL SELECT 'tabla', table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'customer_privacy_events'
UNION ALL SELECT 'funcion', p.proname FROM pg_proc p WHERE p.pronamespace = current_schema()::regnamespace
   AND p.proname IN ('privacy_name', 'privacy_text', 'privacy_serial', 'privacy_imei', 'privacy_imei_base', 'privacy_imei_ok', 'privacy_imei_free', 'privacy_scope', 'privacy_scope_allows', 'privacy_sale_customer',
                     'privacy_debt_customer', 'privacy_claim_customer', 'privacy_resource_customer', 'privacy_changes_ok', 'privacy_update_ok', 'privacy_delete_ok')
UNION ALL SELECT 'trigger', t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace
   AND t.tgname IN ('customer_privacy_guard', 'sale_customer_privacy_guard', 'customer_privacy_event_guard', 'customer_privacy_event_no_truncate',
                    'compatibility_receipt_immutable_delete', 'expense_events_immutable_delete')
 ORDER BY 1, 2;

-- 3. IMEI y seriales que ya parecen un código anónimo (informativo, esperado 0): '00' y 14 dígitos, o un serial que empieza por ANON-.
SELECT count(*) FILTER (WHERE imei1 ~ '^00[0-9]{14}$' OR imei2 ~ '^00[0-9]{14}$') AS imei_como_anonimo,
       count(*) FILTER (WHERE serial LIKE 'ANON-%') AS serial_como_anonimo
  FROM inventory_units;

-- 4. Por cada cuenta cerrada (sin su id ni su correo): lo que la limpieza aún tiene que quitar. Cuenta solo lo que no es anónimo todavía,
--    así que sirve antes y después: tras la limpieza, todo en 0.
SELECT row_number() OVER (ORDER BY u."closedAt", u.id) AS cuenta, u."closedAt"::date AS cerrada, j.phase AS fase,
       (SELECT count(*) FROM "SaleOperation" o WHERE o."userId" = u.id) + (SELECT count(*) FROM sale_money_operations o WHERE o."ownerId" = u.id)
         + (SELECT count(*) FROM expense_operations o WHERE o."ownerId" = u.id) + (SELECT count(*) FROM compatibility_operations o WHERE o."ownerId" = u.id)
         + (SELECT count(*) FROM order_customer_operations o WHERE o."ownerId" = u.id) AS recibos,
       (SELECT count(*) FROM expense_events e WHERE e."ownerId" = u.id) + (SELECT count(*) FROM compatibility_events e WHERE e."ownerId" = u.id) AS eventos_de_recibos,
       (SELECT count(*) FROM customers c WHERE c."ownerId" = u.id AND (c."fullName" <> 'Cliente anónimo' OR c.email IS NOT NULL OR c.address IS NOT NULL OR c.notes IS NOT NULL)) AS clientes_con_datos,
       (SELECT count(*) FROM "Sale" s WHERE s."userId" = u.id AND (s."customerPhone" IS NOT NULL OR s."customerPhoneSnapshot" IS NOT NULL OR s."customerEmailSnapshot" IS NOT NULL
          OR s."customerName" <> 'Cliente anónimo' OR s."customerNameSnapshot" <> 'Cliente anónimo')) AS ventas_con_cliente,
       (SELECT count(*) FROM inventory_units x WHERE x."ownerId" = u.id AND (x.imei1 !~ '^00[0-9]{14}$' OR x.serial NOT LIKE 'ANON-%')) AS unidades_con_imei,
       (SELECT count(*) FROM expenses x WHERE x."ownerId" = u.id AND (x."supplierName" NOT LIKE 'ANON-%' OR x."paymentReference" NOT LIKE 'ANON-%')) AS gastos_con_proveedor,
       (SELECT count(*) FROM expenses x WHERE x."ownerId" = u.id AND (x.description NOT LIKE 'ANON-%' OR x."skipReason" NOT LIKE 'ANON-%' OR x."voidReason" NOT LIKE 'ANON-%'))
         + (SELECT count(*) FROM scheduled_expense_payments x WHERE x."ownerId" = u.id AND (x.description NOT LIKE 'ANON-%' OR x."cancelReason" NOT LIKE 'ANON-%'))
         + (SELECT count(*) FROM recurring_expense_templates x WHERE x."ownerId" = u.id AND x.description NOT LIKE 'ANON-%')
         + (SELECT count(*) FROM inventory_movements x JOIN inventory_items i ON i.id = x."itemId" WHERE i."userId" = u.id AND x.reason NOT LIKE 'ANON-%')
         + (SELECT count(*) FROM item_compatibilities x WHERE x."ownerId" = u.id AND (x.note NOT LIKE 'ANON-%' OR x."reviewReason" NOT LIKE 'ANON-%' OR x."evidenceReference" NOT LIKE 'ANON-%')) AS textos_del_vendedor,
       (SELECT count(*) FROM inventory_batches x WHERE x."userId" = u.id AND (x.plan IS NOT NULL OR x.reason IS NOT NULL)) AS hojas_con_datos
  FROM users u LEFT JOIN account_closure_jobs j ON j."userId" = u.id
 WHERE u."closedAt" IS NOT NULL
 ORDER BY 1;

-- 5. Huella de cifras de todas las cuentas: montos, cantidades y estados. La migración y la limpieza no los cambian.
SELECT (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas,
       (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS libro_pagos, (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS libro_saldos,
       (SELECT coalesce(sum(amount), 0) FROM customer_receipts) AS abonos, (SELECT coalesce(sum(amount), 0) FROM customer_opening_debts) AS deudas_iniciales,
       (SELECT coalesce(sum(amount), 0) FROM expenses WHERE status = 'CONFIRMED') AS gastos,
       (SELECT coalesce(sum(quantity), 0) FROM inventory_movements) AS unidades_movidas, (SELECT count(*) FROM inventory_units) AS unidades,
       (SELECT count(*) FROM warranty_claims) AS reclamos, (SELECT count(*) FROM customers) AS clientes;

-- 6. Registro de Prisma de las dos últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations
 WHERE migration_name IN ('20261210200000_drop_legacy_catalog', '20261211100000_privacy_cleanup')
 ORDER BY started_at;

-- 7. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

ROLLBACK;
