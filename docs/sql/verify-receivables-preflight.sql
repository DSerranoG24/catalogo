-- SOLO LECTURA. Comprobación previa a la migración 20261130100000_receivables_portfolio (Cartera por cobrar, F2-1).
--
-- Uso: ejecutar en el editor SQL de la base que se va a migrar. No modifica nada: la transacción es
-- READ ONLY y termina en ROLLBACK. El editor de Supabase muestra solo el resultado de la última
-- sentencia: ejecuta cada SELECT por separado.
--
-- Esperado ANTES de aplicar:
--   1. Objetos con los nombres que crea la migración: 0 filas.
--   2. Columnas nuevas (customers.creditLimit, sale_payment_entries.openingDebtId/receiptId,
--      customer_credit_entries.openingDebtId) y el valor RECEIPT_ALLOCATION: 0 filas.
--   3. Registro de Prisma: F2a-1 (20261126100000_sale_payments_ledger) aplicada y sin revertir; F2-1 sin fila.
--   4. Filas de los libros: informativo. La migración no las reescribe; ninguna fila actual puede incumplir las
--      CHECK nuevas (todas tienen venta y ningún abono).
--   5. Transacciones abiertas con más de un minuto: informativo. La migración espera como máximo 5 s por cada
--      bloqueo (lock_timeout) y, si no lo obtiene, falla sin cambios.
--
-- Esperado DESPUÉS de aplicar: 1 → 25 filas (3 tablas, 1 tipo, 9 funciones, 9 triggers y 3 índices parciales);
-- 2 → 5 filas; 3 → F2-1 con finished_at y sin rolled_back_at.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crea la migración (deben no existir).
SELECT 'table' AS clase, c.relname AS nombre
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'r'
   AND c.relname IN ('customer_opening_debts', 'customer_receipts', 'receivable_due_date_changes')
UNION ALL
SELECT 'type', t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = current_schema() AND t.typname = 'OpeningDebtStatus'
UNION ALL
SELECT 'function', p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = current_schema() AND p.proname IN ('customer_opening_debt_guard', 'customer_receipt_insert_guard',
   'receivable_due_date_change_insert_guard', 'receivable_entry_signed', 'opening_debt_balance_check', 'opening_debt_balance_trigger',
   'customer_receipt_allocation_check', 'customer_receipt_allocation_trigger', 'receivable_due_date_logged_trigger')
UNION ALL
SELECT 'trigger', tg.tgname FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND tg.tgname IN ('customer_opening_debts_balance', 'customer_receipts_allocation',
   'sale_payment_entries_receipt_allocation', 'sale_due_date_logged', 'customer_opening_debts_due_date_logged',
   'customer_opening_debt_guard', 'customer_receipts_insert_guard', 'receivable_due_date_changes_insert_guard', 'customer_opening_debts_no_truncate')
UNION ALL
SELECT 'index', c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = current_schema() AND c.relkind = 'i'
   AND c.relname IN ('Sale_receivables_due_idx', 'Sale_receivables_customer_due_idx', 'customer_opening_debts_active_due_idx');

-- 2. Columnas nuevas y valor de enum nuevo (deben no existir).
SELECT table_name || '.' || column_name AS nuevo FROM information_schema.columns
 WHERE table_schema = current_schema()
   AND ((table_name = 'customers' AND column_name = 'creditLimit')
     OR (table_name = 'sale_payment_entries' AND column_name IN ('openingDebtId', 'receiptId'))
     OR (table_name = 'customer_credit_entries' AND column_name = 'openingDebtId'))
UNION ALL
SELECT 'SalePaymentEntryKind.' || e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = current_schema() AND t.typname = 'SalePaymentEntryKind' AND e.enumlabel = 'RECEIPT_ALLOCATION';

-- 3. Registro de Prisma: F2a-1 aplicada (aplicada = true, revertida = false) y F2-1 todavía sin fila.
SELECT migration_name, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida FROM _prisma_migrations
 WHERE migration_name IN ('20261126100000_sale_payments_ledger', '20261130100000_receivables_portfolio') ORDER BY migration_name;

-- 4. Filas de los libros (informativo; no se reescriben).
SELECT 'sale_payment_entries' AS tabla, count(*) AS filas FROM sale_payment_entries
UNION ALL SELECT 'customer_credit_entries', count(*) FROM customer_credit_entries
UNION ALL SELECT 'customers', count(*) FROM customers;

-- 5. Transacciones abiertas con más de un minuto (informativo).
SELECT pid, state, (now() - xact_start)::text AS duracion FROM pg_stat_activity
 WHERE datname = current_database() AND xact_start IS NOT NULL AND now() - xact_start > interval '1 minute' AND pid <> pg_backend_pid();

ROLLBACK;
