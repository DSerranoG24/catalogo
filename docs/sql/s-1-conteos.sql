-- SOLO LECTURA. S-1: cuántas filas guardan datos personales, por tabla, separando cuentas abiertas y cerradas.
-- Diagnóstico: docs/s-1-diagnostico.md.
--
-- Uso: pegar en el editor SQL de Supabase. No modifica nada: la transacción es READ ONLY y termina en ROLLBACK.
-- El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- No muestra ningún dato: solo nombres de tabla, nombres de columna y conteos. No copies aquí ningún valor real.
--
-- Qué devuelve:
--   1. Cuentas: total, cerradas y trabajos de cierre por fase.
--   2. Por tabla: filas con algún dato personal (texto no vacío o clave no nula dentro del JSON), en cuentas abiertas y
--      cerradas, y cuántas cuentas cerradas tienen al menos una. Una tabla sin filas no aparece.
--      Esperado hoy (según el código): en cuentas cerradas, 0 en business_profiles, store_operations, account_action_tokens,
--      orders sin anonimizar y users con correo real; el resto puede ser mayor que 0 (es lo que el diagnóstico describe).
--
-- Envía al equipo solo la tabla de resultados.

BEGIN TRANSACTION READ ONLY;

-- 1. Cuentas
SELECT count(*)                                          AS cuentas,
       count(*) FILTER (WHERE "closedAt" IS NOT NULL)    AS cuentas_cerradas,
       (SELECT count(*) FROM account_closure_jobs WHERE phase = 'COMPLETE') AS cierres_completos,
       (SELECT count(*) FROM account_closure_jobs WHERE phase <> 'COMPLETE') AS cierres_en_curso
  FROM users;

-- 2. Filas con datos personales por tabla
WITH filas(tabla, columnas, dueno) AS (
  -- Cuenta y negocio del vendedor
  SELECT 'users', 'email real en cuenta cerrada', id FROM users
   WHERE "closedAt" IS NOT NULL AND email NOT LIKE '%@closed.invalid'
  UNION ALL
  SELECT 'users', 'name', id FROM users WHERE nullif(btrim(name), '') IS NOT NULL
  UNION ALL
  SELECT 'account_action_tokens', 'emailAtIssue', "userId" FROM account_action_tokens
  UNION ALL
  SELECT 'business_profiles', 'contacto, NIT, redes, logo', "ownerId" FROM business_profiles
  UNION ALL
  SELECT 'catalogs', 'contacto, NIT, redes, logo', "userId" FROM catalogs
   WHERE coalesce(nit, "whatsappPhone", phone, email, address, "instagramUrl", "facebookUrl", "tiktokUrl", "logoUrl", "mapUrl") IS NOT NULL
  UNION ALL
  SELECT 'store_operations', 'recibo (sin datos personales desde C-7b)', "ownerId" FROM store_operations

  -- Clientes y pedidos
  UNION ALL
  SELECT 'customers', 'fullName, phone, email, address, notes', "ownerId" FROM customers
  UNION ALL
  SELECT 'orders', 'cliente sin anonimizar', c."userId" FROM orders o JOIN catalogs c ON c.id = o."catalogId"
   WHERE o."anonymizedAt" IS NULL
  UNION ALL
  SELECT 'orders', 'quotationSellerSnapshot', c."userId" FROM orders o JOIN catalogs c ON c.id = o."catalogId"
   WHERE o."quotationSellerSnapshot" IS NOT NULL
  UNION ALL
  SELECT 'order_customer_operations', 'recibo (ids)', "ownerId" FROM order_customer_operations

  -- Ventas y dinero
  UNION ALL
  SELECT 'Sale', 'customerName, customerPhone, *Snapshot', "userId" FROM "Sale"
   WHERE coalesce(nullif(btrim("customerName"), ''), nullif(btrim("customerPhone"), ''), nullif(btrim("customerNameSnapshot"), ''),
                  nullif(btrim("customerPhoneSnapshot"), ''), nullif(btrim("customerEmailSnapshot"), '')) IS NOT NULL
  UNION ALL
  SELECT 'SaleOperation', 'responseSnapshot con cliente', "userId" FROM "SaleOperation"
   WHERE jsonb_path_exists("responseSnapshot", '$.**.customerName ? (@ != null && @ != "")')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerPhone ? (@ != null && @ != "")')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerNameSnapshot ? (@ != null)')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerPhoneSnapshot ? (@ != null)')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerEmailSnapshot ? (@ != null)')
  UNION ALL
  SELECT 'SaleOperation', 'requestHash (todas)', "userId" FROM "SaleOperation"
  UNION ALL
  SELECT 'SaleReturn', 'reason', "userId" FROM "SaleReturn" WHERE nullif(btrim(reason), '') IS NOT NULL
  UNION ALL
  SELECT 'sale_money_operations', 'responseSnapshot con cliente', "ownerId" FROM sale_money_operations
   WHERE jsonb_path_exists("responseSnapshot", '$.**.customerName ? (@ != null && @ != "")')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerPhone ? (@ != null && @ != "")')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerNameSnapshot ? (@ != null)')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerPhoneSnapshot ? (@ != null)')
      OR jsonb_path_exists("responseSnapshot", '$.**.customerEmailSnapshot ? (@ != null)')
      OR jsonb_path_exists("responseSnapshot", '$.**.fullName ? (@ != null)')
  UNION ALL
  SELECT 'sale_money_operations', 'responseSnapshot con reason, methodNote o reference', "ownerId" FROM sale_money_operations
   WHERE jsonb_path_exists("responseSnapshot", '$.**.reason ? (@ != null && @ != "")')
      OR jsonb_path_exists("responseSnapshot", '$.**.methodNote ? (@ != null && @ != "")')
      OR jsonb_path_exists("responseSnapshot", '$.**.reference ? (@ != null && @ != "")')
  UNION ALL
  SELECT 'sale_payment_entries', 'methodNote, reference, reason', "ownerId" FROM sale_payment_entries
   WHERE coalesce(nullif(btrim("methodNote"), ''), nullif(btrim(reference), ''), nullif(btrim(reason), '')) IS NOT NULL
  UNION ALL
  SELECT 'customer_credit_entries', 'methodNote, reference, reason', "ownerId" FROM customer_credit_entries
   WHERE coalesce(nullif(btrim("methodNote"), ''), nullif(btrim(reference), ''), nullif(btrim(reason), '')) IS NOT NULL
  UNION ALL
  SELECT 'customer_receipts', 'methodNote, reference', "ownerId" FROM customer_receipts
   WHERE coalesce(nullif(btrim("methodNote"), ''), nullif(btrim(reference), '')) IS NOT NULL
  UNION ALL
  SELECT 'customer_opening_debts', 'note, voidReason', "ownerId" FROM customer_opening_debts
   WHERE coalesce(nullif(btrim(note), ''), nullif(btrim("voidReason"), '')) IS NOT NULL
  UNION ALL
  SELECT 'receivable_due_date_changes', 'reason', "ownerId" FROM receivable_due_date_changes WHERE nullif(btrim(reason), '') IS NOT NULL

  -- Inventario, unidades y garantías
  UNION ALL
  SELECT 'inventory_units', 'imei1, imei2, serial', "ownerId" FROM inventory_units
  UNION ALL
  SELECT 'inventory_units', 'note', "ownerId" FROM inventory_units WHERE nullif(btrim(note), '') IS NOT NULL
  UNION ALL
  SELECT 'sale_line_units', 'imei1, imei2, serial (vendidos)', "ownerId" FROM sale_line_units
  UNION ALL
  SELECT 'inventory_unit_events', 'reason', "ownerId" FROM inventory_unit_events WHERE nullif(btrim(reason), '') IS NOT NULL
  UNION ALL
  SELECT 'warranty_claims', 'customerReason, outOfWarrantyReason, resolutionReason', "ownerId" FROM warranty_claims
  UNION ALL
  SELECT 'warranty_claim_events', 'reason', "ownerId" FROM warranty_claim_events WHERE nullif(btrim(reason), '') IS NOT NULL
  UNION ALL
  SELECT 'compatibility_operations', 'WARRANTY_CLAIM_* (motivos del cliente)', "ownerId" FROM compatibility_operations
   WHERE "resourceKind" LIKE 'WARRANTY_CLAIM%'
  UNION ALL
  SELECT 'compatibility_operations', 'otros con supplierName', "ownerId" FROM compatibility_operations
   WHERE "resourceKind" NOT LIKE 'WARRANTY_CLAIM%' AND jsonb_path_exists("responseSnapshot", '$.**.supplierName ? (@ != null && @ != "")')
  UNION ALL
  SELECT 'inventory_movements', 'supplierName, supplierNote', i."userId" FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId"
   WHERE coalesce(nullif(btrim(m."supplierName"), ''), nullif(btrim(m."supplierNote"), '')) IS NOT NULL
  UNION ALL
  SELECT 'inventory_batches', 'plan, receipt', "userId" FROM inventory_batches WHERE plan IS NOT NULL OR receipt IS NOT NULL
  UNION ALL
  SELECT 'inventory_batch_rows', 'values', b."userId" FROM inventory_batch_rows r JOIN inventory_batches b ON b.id = r."batchId"
  UNION ALL
  SELECT 'inventory_workbooks', 'snapshot', "userId" FROM inventory_workbooks
  UNION ALL
  SELECT 'item_compatibilities', 'note, evidenceReference, reviewReason', "ownerId" FROM item_compatibilities
   WHERE coalesce(nullif(btrim(note), ''), nullif(btrim("evidenceReference"), ''), nullif(btrim("reviewReason"), '')) IS NOT NULL

  -- Gastos
  UNION ALL
  SELECT 'expenses', 'supplierName', "ownerId" FROM expenses WHERE nullif(btrim("supplierName"), '') IS NOT NULL
  UNION ALL
  SELECT 'expenses', 'paymentMethodNote, paymentReference, skipReason, voidReason', "ownerId" FROM expenses
   WHERE coalesce(nullif(btrim("paymentMethodNote"), ''), nullif(btrim("paymentReference"), ''), nullif(btrim("skipReason"), ''),
                  nullif(btrim("voidReason"), '')) IS NOT NULL
  UNION ALL
  SELECT 'recurring_expense_templates', 'supplierName', "ownerId" FROM recurring_expense_templates WHERE nullif(btrim("supplierName"), '') IS NOT NULL
  UNION ALL
  SELECT 'scheduled_expense_payments', 'supplierName', "ownerId" FROM scheduled_expense_payments WHERE nullif(btrim("supplierName"), '') IS NOT NULL
  UNION ALL
  SELECT 'expense_operations', 'responseSnapshot con supplierName', "ownerId" FROM expense_operations
   WHERE jsonb_path_exists("responseSnapshot", '$.**.supplierName ? (@ != null && @ != "")')
  UNION ALL
  SELECT 'expense_events', 'before/after con supplierName', "ownerId" FROM expense_events
   WHERE jsonb_path_exists(after, '$.**.supplierName ? (@ != null && @ != "")')
      OR (before IS NOT NULL AND jsonb_path_exists(before, '$.**.supplierName ? (@ != null && @ != "")'))
)
SELECT f.tabla,
       f.columnas,
       count(*) FILTER (WHERE u."closedAt" IS NULL)              AS filas_cuentas_abiertas,
       count(*) FILTER (WHERE u."closedAt" IS NOT NULL)          AS filas_cuentas_cerradas,
       count(DISTINCT f.dueno) FILTER (WHERE u."closedAt" IS NOT NULL) AS cuentas_cerradas_con_filas
  FROM filas f
  JOIN users u ON u.id = f.dueno
 GROUP BY f.tabla, f.columnas
 ORDER BY f.tabla, f.columnas;

ROLLBACK;
