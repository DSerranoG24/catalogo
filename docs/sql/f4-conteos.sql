-- SOLO LECTURA. F4-0: servicios existentes en Inventario y sus ventas, antes de diseñar Servicio técnico.
-- Diagnóstico: docs/f4-diagnostico.md (pregunta 2).
--
-- Uso: pegar en el editor SQL de Supabase. No modifica nada: la transacción es READ ONLY y termina en ROLLBACK.
-- El editor de Supabase muestra solo el resultado de la última sentencia: ejecuta cada SELECT por separado
-- (selecciona el bloque y pulsa Run).
--
-- No muestra nombres, teléfonos, correos ni IMEI: solo conteos e importes. «cuenta_1», «cuenta_2»… es un número de orden,
-- no un identificador. Puedes enviar al equipo todas las tablas de resultados.
--
-- Qué es una línea de servicio: la que tiene precio de lista copiado ("listPrice" no nulo, solo lo escriben los servicios
-- desde I-7) o la de un producto de tipo SERVICE. Los importes son los de venta (COP), sin restar devoluciones; la consulta 4
-- da las devoluciones aparte.
--
-- Qué decide cada una:
--   1-2. Cuántas referencias hay que archivar en F4-7 y de cuántas cuentas.
--   3-4. Qué historial queda apuntando a ellas (no se toca).
--   5.   Borradores y ventas confirmadas sin entregar con servicios: deben poder terminar después de archivar.
--   6.   Garantías y reclamos abiertos sobre servicios.
--   7.   Equipos en estados que afectan a «Pasar a inventario» y a las garantías.
--   8.   Servicios con existencias o movimientos: esperado 0 y 0.
--   9.   Si el bucket de fotos es privado: esperado public = false.

BEGIN TRANSACTION READ ONLY;

-- 1. Referencias de tipo servicio: totales.
SELECT count(*)                                                        AS servicios,
       count(*) FILTER (WHERE p.status = 'ACTIVE')                     AS activos,
       count(*) FILTER (WHERE p.status = 'ARCHIVED')                   AS archivados,
       count(DISTINCT p."ownerId")                                     AS cuentas_con_servicios,
       count(DISTINCT p."ownerId") FILTER (WHERE u."closedAt" IS NULL) AS cuentas_abiertas_con_servicios,
       (SELECT count(*) FROM inventory_items i JOIN inventory_products s ON s.id = i."productId" WHERE s.kind = 'SERVICE') AS variantes
  FROM inventory_products p JOIN users u ON u.id = p."ownerId"
 WHERE p.kind = 'SERVICE';

-- 2. Por cuenta, sin identificarla.
SELECT 'cuenta_' || row_number() OVER (ORDER BY count(*) DESC, p."ownerId") AS cuenta,
       count(*) FILTER (WHERE p.status = 'ACTIVE')   AS activos,
       count(*) FILTER (WHERE p.status = 'ARCHIVED') AS archivados,
       bool_or(u."closedAt" IS NOT NULL)             AS cuenta_cerrada
  FROM inventory_products p JOIN users u ON u.id = p."ownerId"
 WHERE p.kind = 'SERVICE'
 GROUP BY p."ownerId"
 ORDER BY count(*) DESC, p."ownerId";

-- 3. Ventas con líneas de servicio, por estado, y su total.
SELECT s.status::text                                              AS estado,
       count(DISTINCT s.id)                                        AS ventas_con_servicio,
       count(*)                                                    AS lineas_de_servicio,
       sum(l."lineTotal")                                          AS total_de_servicios_cop,
       count(*) FILTER (WHERE l."unitCost" IS NULL)                AS lineas_sin_costo,
       count(DISTINCT s.id) FILTER (WHERE EXISTS (
         SELECT 1 FROM "SaleLine" o JOIN inventory_items oi ON oi.id = o."inventoryItemId" LEFT JOIN inventory_products op ON op.id = oi."productId"
          WHERE o."saleId" = s.id AND o."listPrice" IS NULL AND op.kind IS DISTINCT FROM 'SERVICE')) AS ventas_que_mezclan_productos,
       min(s."createdAt")::date                                    AS primera,
       max(s."createdAt")::date                                    AS ultima
  FROM "SaleLine" l
  JOIN "Sale" s ON s.id = l."saleId"
  JOIN inventory_items i ON i.id = l."inventoryItemId"
  LEFT JOIN inventory_products p ON p.id = i."productId"
 WHERE l."listPrice" IS NOT NULL OR p.kind = 'SERVICE'
 GROUP BY s.status
 ORDER BY s.status;

-- 4. Devoluciones de líneas de servicio. «revendibles» mayor que 0 significa que la devolución también restó el costo.
SELECT count(*)                                                                AS lineas_devueltas,
       coalesce(sum(rl."receivedQuantity"), 0)                                 AS cantidad,
       coalesce(sum(rl."resellableQuantity"), 0)                               AS revendibles,
       coalesce(sum((l."unitPrice" - l."unitDiscount") * rl."receivedQuantity"), 0) AS valor_devuelto_cop
  FROM "SaleReturnLine" rl
  JOIN "SaleLine" l ON l.id = rl."saleLineId"
  JOIN inventory_items i ON i.id = l."inventoryItemId"
  LEFT JOIN inventory_products p ON p.id = i."productId"
 WHERE l."listPrice" IS NOT NULL OR p.kind = 'SERVICE';

-- 5. Ventas abiertas con servicios: borradores y confirmadas sin entregar.
SELECT s.status::text AS estado, count(DISTINCT s.id) AS ventas, count(DISTINCT s."userId") AS cuentas,
       count(DISTINCT s.id) FILTER (WHERE s."createdAt" < now() - interval '30 days') AS con_mas_de_30_dias
  FROM "Sale" s
 WHERE s.status IN ('DRAFT', 'CONFIRMED')
   AND EXISTS (SELECT 1 FROM "SaleLine" l JOIN inventory_items i ON i.id = l."inventoryItemId" LEFT JOIN inventory_products p ON p.id = i."productId"
                WHERE l."saleId" = s.id AND (l."listPrice" IS NOT NULL OR p.kind = 'SERVICE'))
 GROUP BY s.status
 ORDER BY s.status;

-- 6. Garantías y reclamos sobre servicios.
SELECT (SELECT count(*) FROM inventory_items i JOIN inventory_products p ON p.id = i."productId"
         WHERE p.kind = 'SERVICE' AND i."warrantyDays" > 0)                                                  AS servicios_con_dias_de_garantia,
       (SELECT count(*) FROM sale_line_warranties w JOIN inventory_items i ON i.id = w."itemId" JOIN inventory_products p ON p.id = i."productId"
         WHERE p.kind = 'SERVICE')                                                                           AS garantias_registradas,
       (SELECT count(*) FROM sale_line_warranties w JOIN inventory_items i ON i.id = w."itemId" JOIN inventory_products p ON p.id = i."productId"
         WHERE p.kind = 'SERVICE' AND w."endsOn" >= (now() AT TIME ZONE 'America/Bogota')::date)             AS garantias_vigentes,
       (SELECT count(*) FROM warranty_claims c JOIN inventory_items i ON i.id = c."itemId" JOIN inventory_products p ON p.id = i."productId"
         WHERE p.kind = 'SERVICE')                                                                           AS reclamos_de_servicios,
       (SELECT count(*) FROM warranty_claims WHERE status = 'OPEN')                                          AS reclamos_abiertos_de_todo,
       (SELECT count(*) FROM warranty_claims WHERE status = 'IN_SERVICE')                                    AS reclamos_en_servicio_esperado_0;

-- 7. Equipos con IMEI por estado (IN_REPAIR debería ser 0: ningún código lo escribe hoy).
SELECT status::text AS estado, count(*) AS equipos, count(DISTINCT "ownerId") AS cuentas
  FROM inventory_units
 GROUP BY status
 ORDER BY status;

-- 8. Servicios con existencias o movimientos (esperado 0 y 0).
SELECT (SELECT count(*) FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" WHERE p.kind = 'SERVICE'
         AND (i.stock <> 0 OR i."damagedStock" <> 0 OR i."atSupplierStock" <> 0)) AS servicios_con_existencias,
       (SELECT count(*) FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" JOIN inventory_products p ON p.id = i."productId"
         WHERE p.kind = 'SERVICE')                                                AS movimientos_de_servicios;

-- 9. El bucket de fotos (solo existe en Supabase). Esperado: una fila product-images con public = false.
SELECT id AS bucket, public, file_size_limit, allowed_mime_types FROM storage.buckets ORDER BY id;

ROLLBACK;
