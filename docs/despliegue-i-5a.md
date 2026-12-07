# Runbook: Inventario v2 I-5a, celulares por IMEI (`20261203100000_inventory_units`)

Preparado el 3 de diciembre de 2026 para que el responsable aplique en producción la migración de I-5a y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Sigue la estructura del [runbook de I-4](despliegue-i-4.md) y reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2), el volcado manual (2.1 a 2.6) y la cuenta de prueba (7.0). Complementa [migraciones](migrations.md) y el [contrato de Inventario v2, sección 9.5](inventory-v2-contract.md#95-i-5a-implementada-celulares-por-imei-esquema-y-api).

**Requisito:** I-4 (`20261202100000_inventory_damaged_buckets`) aplicada y su código publicado. La consulta 3 lo comprueba.

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261203100000_inventory_units` | **Aditiva**, en una transacción con `lock_timeout` de 5 s. **No reescribe filas.** Crea el tipo `InventoryUnitStatus`; 3 tablas (`inventory_units`, `inventory_unit_events`, `sale_line_units`) con sus índices y FK compuestas por dueño; la columna `inventory_movements.unitId` (nula) con su índice, su FK `(unitId, itemId)` y la CHECK `inventory_movements_unit_check`; 3 CHECK de las tablas nuevas; 8 funciones y 10 triggers. Valida la FK y la CHECK nuevas sobre todo el libro de movimientos. |
| API (`catalog-api`) | Referencias `UNIT`, alta de equipos por IMEI, conversión `QUANTITY` → `UNIT`, elección del equipo al confirmar y al convertir un pedido, reserva, entrega, cancelación y devolución por unidad, averiados por unidad con la reposición del proveedor, y las lecturas (equipos de una variante, búsqueda por IMEI o serial, historial de un equipo). |
| Frontend (`catalog-generator`) | **Sin cambios** (la interfaz llega en I-5b). |

**Ensayo de la migración (3/12/2026)** en un clúster PostgreSQL 17 local desechable: `test:inventory-units-postgres` aplica las 45 migraciones anteriores, escribe con SQL los datos de la API publicada (dos dueños y **10 000 artículos con 100 000 movimientos** de un tercero), ejecuta esta misma consulta previa antes y después, y aplica I-5a con `prisma migrate deploy` en **1,1 a 4,1 s** según la vuelta (proceso de Prisma incluido; 1,1 a 1,3 s en cuatro de las cinco vueltas, 4,1 s en la primera, con el clúster recién creado). Comprueba: sin deriva frente a `schema.prisma`, las reglas de la base de datos, el `INSERT` de la API publicada, el alta, la conversión, la venta, la reserva, la entrega, la cancelación, las devoluciones, la conversión de pedidos, los averiados por unidad, stock = unidades `AVAILABLE`, la búsqueda por IMEI, los reintentos y el aislamiento. También pasan las suites PostgreSQL anteriores (ver [estado](estado.md)).

**Bloqueos:** `ALTER TABLE` sobre `inventory_movements` toma `ACCESS EXCLUSIVE` hasta el `COMMIT`; validar la FK y la CHECK recorre todo el libro. Crear las FK hacia `inventory_items`, `"Sale"`, `"SaleLine"` y `"SaleReturn"` toma un bloqueo `SHARE ROW EXCLUSIVE` sobre esas tablas. Mientras tanto esperan las ventas, los movimientos de inventario, los lotes y la publicación. Si otra transacción ocupa alguna de esas tablas más de 5 s, la migración falla sin cambios (paso 4). Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **El código publicado hoy funciona con el esquema nuevo:** su cliente de Prisma no conoce las tablas nuevas ni `unitId`; lo que escribe (movimientos sin `unitId`, artículos sin referencia, ventas, devoluciones) es todo de referencias `QUANTITY`, que siguen como antes. Los triggers nuevos solo actúan sobre referencias `UNIT`, que la API publicada no crea. El ensayo lo comprueba con el `INSERT` que envía y con su código de movimientos y de alta.
- **La API nueva necesita la migración:** su cliente lee `units` en las ventas y en el inventario y la clase de la referencia al mover existencias. Sin la migración fallarían Inventario y Vender. Por eso la migración va antes del push.
- **El frontend publicado funciona con la API nueva:** las respuestas solo ganan campos (`units` en las líneas de venta y en las variantes, `units` en el resumen, `unitId` en los movimientos). Un producto `UNIT` solo se crea por la API nueva; mientras no exista I-5b, el frontend publicado no lo crea.

## 0. Preparación (sin tocar producción)

```powershell
git status                          # limpio, en la rama que se va a publicar
git log --oneline -5
cd catalog-api;          npm.cmd ci; npm.cmd run build; npm.cmd test
cd ..\catalog-generator; npm.cmd ci; npm.cmd run lint; npm.cmd run build; npm.cmd test
```

Opcional, con un clúster local de prueba (nunca producción):

```powershell
cd catalog-api; npm.cmd run build
$env:ALLOW_LOCAL_DB_TESTS = "1"
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:inventory-units-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-inventory-units-preflight.sql`](sql/verify-inventory-units-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado (la 5b va comentada: es solo para después).

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos que crea la migración | 0 filas. | Algún objeto ya existe y la migración fallaría completa: **no migres**. |
| 2. Columna `inventory_movements.unitId` | 0 filas. | Igual que la 1. |
| 3. Registro de Prisma | Dos filas: `20261201100000_inventory_v2_base` y `20261202100000_inventory_damaged_buckets`, ambas `aplicada = true` y `revertida = false`. Ninguna de I-5a. | Sin I-4: **detente** y aplica antes el [runbook de I-4](despliegue-i-4.md). Con fila de I-5a: alguien la aplicó o la intentó (paso 4). |
| 4. Referencias `UNIT` | `referencias_unit = 0`. | Una referencia `UNIT` sin unidades quedaría descuadrada (stock ≠ unidades): **no migres** y avisa. |
| 5. Cada cubo frente al libro | 0 filas. | No impide la migración, pero esos artículos seguirían descuadrados. Anota solo los id y avisa antes de seguir. |
| 6. Volumen | Informativo: anota `articulos`, `movimientos` y `ventas`. | — |
| 7. Transacciones de más de un minuto | Idealmente 0 filas. | Espera a que terminen o elige otro momento. |

**Resultados del ensayo local** (los de producción tendrán otros volúmenes):

| Consulta | Antes | Después |
| --- | --- | --- |
| 1 | 0 filas | 29 filas: 5 `constraint`, 8 `function`, 2 `index`, 3 `table`, 10 `trigger`, 1 `type` |
| 2 | 0 filas | 1 fila (`inventory_movements.unitId`) |
| 3 | I-1 e I-4 aplicadas | I-1, I-4 e I-5a aplicadas, ninguna revertida |
| 4 | `referencias_unit = 0` | `referencias_unit = 0` |
| 5 | 0 filas | 0 filas |
| 5b | — (comentada) | 0 filas; `unidades = 0`, `movimientos_con_unidad = 0`, `ventas_con_unidades = 0` |
| 6 | `articulos = 10 004`, `movimientos = 100 004`, `ventas = 0` | las mismas cifras |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama que se publicará activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261203100000_inventory_units`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

`prisma:migrate:deploy` ejecuta `prisma migrate deploy`. Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite la consulta previa:
- **Consulta 1:** ahora **29 filas**: 5 `constraint`, 8 `function`, 2 `index`, 3 `table`, 10 `trigger` y 1 `type`.
- **Consulta 2:** 1 fila.
- **Consulta 3:** I-1, I-4 e I-5a con `aplicada = true` y `revertida = false`.
- **Consulta 4:** `referencias_unit = 0`. **Consulta 5:** 0 filas.
- **Consulta 5b** (quita los `--` de sus líneas SQL): **0 filas** en la comparación, y `unidades = 0`, `movimientos_con_unidad = 0`, `ventas_con_unidades = 0`.
- **Consulta 6:** las mismas cifras que antes.

### Comprobar que, en las variantes `UNIT`, stock = unidades `AVAILABLE`

Es la 5b del archivo, la que se repite después de cada uso (y en la prueba de humo). Solo lectura:

```sql
SELECT i.id AS articulo, i.stock, i."damagedStock", i."atSupplierStock",
       count(u.id) FILTER (WHERE u.status = 'AVAILABLE') AS unidades_disponibles,
       count(u.id) FILTER (WHERE u.status IN ('DAMAGED', 'IN_REPAIR')) AS unidades_averiadas,
       count(u.id) FILTER (WHERE u.status = 'AT_SUPPLIER') AS unidades_en_proveedor
  FROM inventory_items i JOIN inventory_products p ON p.id = i."productId" AND p."ownerId" = i."userId"
  LEFT JOIN inventory_units u ON u."itemId" = i.id
 WHERE p.kind = 'UNIT'
 GROUP BY i.id, i.stock, i."damagedStock", i."atSupplierStock"
HAVING i.stock <> count(u.id) FILTER (WHERE u.status = 'AVAILABLE')
    OR i."damagedStock" <> count(u.id) FILTER (WHERE u.status IN ('DAMAGED', 'IN_REPAIR'))
    OR i."atSupplierStock" <> count(u.id) FILTER (WHERE u.status = 'AT_SUPPLIER')
 ORDER BY i.id LIMIT 50;
```

Esperado: **0 filas** (la base lo exige además al confirmar cada transacción, con el trigger diferido `inventory_unit_counters`).

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

La migración es una sola transacción (`BEGIN … COMMIT`): si falla, **no deja cambios parciales**.

1. `migrate deploy` muestra `P3018`. Un nuevo intento mostraría `P3009`: no reintentes a ciegas.
2. Causas esperables: `canceling statement due to lock timeout` (otra transacción ocupaba una tabla más de 5 s); un objeto con el mismo nombre (consultas 1 y 2); un permiso insuficiente.
3. Confirma que las consultas 1 y 2 vuelven a dar 0 filas: nada quedó creado.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261203100000_inventory_units
   ```

5. Si fue el bloqueo, repite desde el paso 1 en un momento sin actividad. En cualquier otro caso, **no publiques el código** hasta resolver la causa. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien, con autorización, publica la rama `i-5a` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez (el frontend no cambia).

## 6. Comprobar Render y Vercel

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma, y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.

## 7. Prueba de humo, en la cuenta de prueba

En la **cuenta de prueba** (ventana privada), nunca en la cuenta real. Sin interfaz de equipos hasta I-5b, la prueba comprueba que nada de lo publicado cambió:

1. **Inventario:** la lista, la ficha, una entrada y un «Marcar averiado» de un producto `HUMO` funcionan como antes.
2. **Vender:** una venta de un producto por cantidad, confirmada y entregada; después una devolución de 1 revendible.
3. **Pedido:** convierte un pedido de prueba en venta confirmada.
4. **Base de datos** (SQL Editor, solo lectura): repite las consultas 5 y 5b: 0 filas. Las ventas nuevas no tienen equipos: `SELECT count(*) FROM sale_line_units;` → 0.

Los flujos por IMEI (alta, venta, reserva, devolución, averiados por unidad) se prueban en la cuenta de prueba cuando se publique la interfaz de I-5b.

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior (el código publicado antes funciona con el esquema nuevo).
