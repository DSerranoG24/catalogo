-- SOLO LECTURA. Comprobación previa y posterior a las cinco migraciones de A-1a (negocio y miembros): 20261226100000_businesses,
-- 20261226110000_business_owns_inventory, 20261226120000_business_owns_sales, 20261226130000_business_owns_rest y
-- 20261226140000_business_actor_member. Runbook: docs/despliegue-a-1a.md.
--
-- Uso: pegar en el editor SQL de Supabase de la base que se va a migrar. No modifica nada: la transacción es READ ONLY y termina en
-- ROLLBACK. El editor muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado (selecciona el bloque y pulsa
-- Run). Ninguna consulta muestra datos de una persona ni textos del negocio: solo cuentas y nombres de objetos.
--
-- Esperado ANTES de aplicar:
--   1. Objetos nuevos: 0 filas.
--   2. Llaves hacia las personas: propiedad = 42, autor = 23, sin_validar = 0.
--   3. Datos que impedirían el cambio: todo en 0.
--   4. Huella: anótala completa. Después de migrar debe ser idéntica si nadie vendió ni editó entre medias.
--   5. Registro de Prisma: M-1 con aplicada = true y revertida = false; ninguna fila de A-1a.
--   6. Transacciones abiertas con más de un minuto: 0 filas. Con alguna, espera: cada paso reintenta unos 20 s y se rinde.
--   7. No la ejecutes antes de migrar: las tablas todavía no existen y falla.
--
-- Esperado DESPUÉS de aplicar las cinco:
--   1 → 15 filas: 2 tablas, 2 tipos, 5 funciones y 6 disparadores.  2 → propiedad = 0, autor = 1, sin_validar = 0.  3 y 4 → lo mismo que antes.
--   5 → las seis con aplicada = true y revertida = false.  7 → negocios = miembros = cuentas; lo demás en 0.

BEGIN TRANSACTION READ ONLY;

-- 1. Objetos que crean las migraciones (antes: 0 filas).
SELECT 'tabla' AS tipo, relname::text AS nombre FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' AND relname IN ('businesses', 'business_members')
UNION ALL SELECT 'tipo', typname::text FROM pg_type WHERE typnamespace = current_schema()::regnamespace AND typname IN ('BusinessRole', 'BusinessMemberStatus')
UNION ALL SELECT 'función', proname::text FROM pg_proc WHERE pronamespace = current_schema()::regnamespace AND proname IN ('user_own_business', 'user_closes_business', 'business_guard', 'business_member_guard', 'business_keeps_owner')
UNION ALL SELECT 'disparador', t.tgname::text FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relnamespace = current_schema()::regnamespace AND NOT t.tgisinternal AND t.tgname IN ('user_own_business', 'user_closes_business', 'business_guard', 'business_member_guard', 'business_keeps_owner', 'business_member_keeps_owner')
 ORDER BY 1, 2;

-- 2. Llaves de una sola columna hacia users: las de propiedad (ownerId, userId) y las del autor. Quedan fuera las de la propia cuenta.
SELECT count(*) FILTER (WHERE a.attname IN ('ownerId', 'userId')) AS propiedad, count(*) FILTER (WHERE a.attname NOT IN ('ownerId', 'userId')) AS autor,
       count(*) FILTER (WHERE NOT k.convalidated) AS sin_validar
  FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
 WHERE k.contype = 'f' AND k.connamespace = current_schema()::regnamespace AND k.confrelid = 'users'::regclass
   AND k.conrelid::regclass::text NOT IN ('account_action_tokens', 'account_closure_jobs', 'business_members');

-- 3. Autores que no son el dueño: la base ya lo impide; si hubiera alguno, el paso 5 fallaría.
SELECT (SELECT count(*) FROM inventory_items WHERE "archivedById" IS NOT NULL AND "archivedById" <> "userId") AS variantes,
       (SELECT count(*) FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" WHERE m."actorUserId" <> i."userId") AS movimientos,
       (SELECT count(*) FROM purchases WHERE "actorUserId" <> "ownerId") + (SELECT count(*) FROM supplier_returns WHERE "actorUserId" <> "ownerId") AS compras,
       (SELECT count(*) FROM service_orders WHERE "createdById" <> "ownerId") + (SELECT count(*) FROM service_order_events WHERE "actorId" <> "ownerId")
         + (SELECT count(*) FROM service_order_notes WHERE "authorId" <> "ownerId") + (SELECT count(*) FROM service_order_photos WHERE "createdById" <> "ownerId")
         + (SELECT count(*) FROM service_order_costs WHERE "createdById" <> "ownerId") AS taller,
       (SELECT count(*) FROM warranty_claims WHERE "openedById" <> "ownerId" OR "resolvedById" <> "ownerId") + (SELECT count(*) FROM warranty_claim_events WHERE "actorId" <> "ownerId") AS garantias,
       (SELECT count(*) FROM inventory_unit_events WHERE "actorId" <> "ownerId") AS equipos,
       (SELECT count(*) FROM customer_privacy_events WHERE "actorId" <> "ownerId") AS privacidad;

-- 4. Huella: cuentas, dinero y existencias. Las migraciones no la cambian.
SELECT (SELECT count(*) FROM users) AS cuentas, (SELECT count(*) FROM users WHERE "closedAt" IS NOT NULL) AS cerradas,
       (SELECT count(*) FROM "Sale") AS ventas, (SELECT coalesce(sum(total), 0) FROM "Sale") AS total_ventas, (SELECT coalesce(sum(amount), 0) FROM sale_payment_entries) AS cobros,
       (SELECT coalesce(sum(amount), 0) FROM customer_credit_entries) AS saldos_clientes, (SELECT count(*) FROM customers) AS clientes,
       (SELECT count(*) FROM inventory_items) AS variantes, (SELECT coalesce(sum(stock + "damagedStock" + "atSupplierStock"), 0) FROM inventory_items) AS existencias, (SELECT count(*) FROM inventory_movements) AS movimientos,
       (SELECT count(*) FROM purchases) AS compras, (SELECT coalesce(sum(total), 0) FROM purchases) AS total_compras, (SELECT coalesce(sum(amount), 0) FROM supplier_payments) AS pagos_proveedores,
       (SELECT coalesce(sum(amount), 0) FROM expenses) AS gastos, (SELECT count(*) FROM service_orders) AS ordenes, (SELECT count(*) FROM orders) AS pedidos;

-- 5. Registro de Prisma de las últimas migraciones.
SELECT migration_name AS migracion, finished_at IS NOT NULL AS aplicada, rolled_back_at IS NOT NULL AS revertida, started_at
  FROM _prisma_migrations WHERE migration_name >= '20261225100000_store_brand' ORDER BY started_at;

-- 6. Transacciones abiertas hace más de un minuto (bloquearían la migración).
SELECT pid, state, (now() - xact_start)::text AS abierta_hace, left(query, 60) AS consulta
  FROM pg_stat_activity
 WHERE xact_start < now() - INTERVAL '1 minute' AND pid <> pg_backend_pid();

-- 7. SOLO DESPUÉS de migrar: un negocio y un dueño por cuenta, con el mismo id, y cerrados los de las cuentas cerradas.
SELECT (SELECT count(*) FROM businesses) AS negocios, (SELECT count(*) FROM business_members) AS miembros, (SELECT count(*) FROM users) AS cuentas,
       (SELECT count(*) FROM users u LEFT JOIN businesses b ON b.id = u.id WHERE b.id IS NULL OR b."closedAt" IS DISTINCT FROM u."closedAt") AS negocios_mal,
       (SELECT count(*) FROM users u LEFT JOIN business_members m ON m."businessId" = u.id AND m."userId" = u.id AND m.role = 'OWNER' AND m.status = 'ACTIVE' WHERE m.id IS NULL) AS duenos_mal;

ROLLBACK;
