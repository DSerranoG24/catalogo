# Runbook: Inventario v2 I-4, averiados (`20261202100000_inventory_damaged_buckets`)

Preparado el 2 de diciembre de 2026 para que el responsable aplique en producción la migración de I-4 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Sigue la estructura del [runbook de I-1](despliegue-i-1.md) y reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2), el volcado manual (2.1 a 2.6) y la cuenta de prueba (7.0). Complementa [migraciones](migrations.md) y el [contrato de Inventario v2, sección 9.4](inventory-v2-contract.md#94-i-4-implementada-averiados).

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261202100000_inventory_damaged_buckets` | **Aditiva**, en una transacción con `lock_timeout` de 5 s. **No reescribe filas.** Crea el tipo `InventoryBucket` (`AVAILABLE`, `DAMAGED`, `AT_SUPPLIER`); 2 columnas en `inventory_items` (`damagedStock`, `atSupplierStock`, con 0); 6 en `inventory_movements` (`bucket` con `AVAILABLE`, `transferId`, `lossUnitCost`, `lossTotal`, `supplierName`, `supplierNote`); 1 índice; sustituye 3 CHECK (`type`, `balance`, `sale_role_type`) y crea 5 (`inventory_items_buckets_check`, `bucket`, `transfer`, `loss`, `supplier`); sustituye la función `inventory_versions` y crea la función y el trigger diferido `inventory_transfer_pair`. Valida las CHECK sobre todas las filas existentes. |
| API (`catalog-api`) | Acciones sobre cubos (`POST /inventory/variants/:id/buckets`), las devoluciones dañadas entran a averiados, los tres cubos en la lista y el detalle, el filtro `damaged`, y las cifras nuevas en `GET /inventory/summary`. |
| Frontend (`catalog-generator`) | La tarjeta y el chip «Averiados», «Existencias por estado» con sus acciones en la ficha, el historial con traslados y bajas, y el aviso «lo dañado pasa a averiados» al devolver una venta. |

**Ensayo de la migración (2/12/2026)** en un clúster PostgreSQL 17 local desechable: `test:inventory-damaged-postgres` aplica las 44 migraciones anteriores, escribe con SQL los datos de la API publicada (dos dueños y **10 000 artículos con 100 000 movimientos** de un tercero), ejecuta esta misma consulta previa antes y después, y aplica I-4 con `prisma migrate deploy` en **1,2 a 2,1 s** (proceso de Prisma incluido). Comprueba: sin deriva frente a `schema.prisma`, las CHECK, el `INSERT` de la API publicada, cada transición, las pérdidas, una devolución dañada, la suma del libro por cubo, los reintentos y el aislamiento. También pasan las suites PostgreSQL anteriores (ver [estado](estado.md)).

**Bloqueos:** `ALTER TABLE` sobre `inventory_items` e `inventory_movements` toma `ACCESS EXCLUSIVE` hasta el `COMMIT`; validar las CHECK recorre todo el libro (en el ensayo, unos 1,2 s con 100 000 movimientos). Mientras tanto esperan las ventas, los movimientos de inventario, los lotes y la publicación. Si otra transacción ocupa alguna de esas tablas más de 5 s, la migración falla sin cambios (paso 4). Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **El código publicado hoy funciona con el esquema nuevo:** su cliente de Prisma no conoce las columnas nuevas; lo que escribe cae en `AVAILABLE` (valor por defecto) y cumple las CHECK nuevas, que conservan el significado de `IN`, `OUT` y `ADJUSTMENT`. El ensayo lo comprueba con el `INSERT` que envía y con su código de movimientos y de alta. Mientras no se publique el código nuevo, una devolución dañada sigue sin movimiento, como hoy.
- **La API nueva necesita la migración:** su cliente nombra `bucket`, `damagedStock`, etc. Sin la migración fallarían Inventario, Vender y las devoluciones. Por eso la migración va antes del push.
- El frontend nuevo usa la API nueva: se publican juntos con el push.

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
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:inventory-damaged-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-inventory-damaged-preflight.sql`](sql/verify-inventory-damaged-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado (la 5b va comentada: es solo para después).

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos que crea la migración | 0 filas. | Algún objeto ya existe y la migración fallaría completa: **no migres**. |
| 2. Columnas nuevas | 0 filas. | Igual que la 1. |
| 3. Registro de Prisma | Una fila: `20261201100000_inventory_v2_base`, `aplicada = true`, `revertida = false`. Ninguna de I-4. | Sin I-1: **detente** y aplica antes el [runbook de I-1](despliegue-i-1.md). Con fila de I-4: alguien la aplicó o la intentó (paso 4). |
| 4. Filas incompatibles | `incompatibles = 0`. | Una fila con otro tipo o una devolución dañada escrita a mano haría fallar la migración sin cambios. **No migres**: avísalo. |
| 5. Libro frente a existencias | 0 filas. | No impide la migración, pero esos artículos seguirían descuadrados después. Anótalos (solo los id) y avisa antes de seguir. |
| 6. Volumen | Informativo: anota `articulos` y `movimientos`. | — |
| 7. Transacciones de más de un minuto | Idealmente 0 filas. | Espera a que terminen o elige otro momento. |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama que se publicará activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261202100000_inventory_damaged_buckets`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

`prisma:migrate:deploy` ejecuta `prisma migrate deploy`. Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite la consulta previa:
- **Consulta 1:** ahora **9 filas**: 5 `constraint`, 1 `function`, 1 `index`, 1 `trigger` y 1 `type`.
- **Consulta 2:** 8 filas.
- **Consulta 3:** I-1 e I-4 con `aplicada = true` y `revertida = false`.
- **Consulta 4:** `incompatibles = 0`. **Consulta 5:** 0 filas.
- **Consulta 5b** (quita los `--` de sus líneas SQL): **0 filas** en la comparación por cubo, y `en_otro_cubo = 0`. Esta es la confirmación de que los saldos por cubo cuadran con el libro.
- **Consulta 6:** las mismas cifras que antes.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

La migración es una sola transacción (`BEGIN … COMMIT`): si falla, **no deja cambios parciales**.

1. `migrate deploy` muestra `P3018`. Un nuevo intento mostraría `P3009`: no reintentes a ciegas.
2. Causas esperables: `canceling statement due to lock timeout` (otra transacción ocupaba una tabla más de 5 s); un objeto con el mismo nombre (consultas 1 y 2); una fila incompatible (consulta 4); un permiso insuficiente.
3. Confirma que las consultas 1 y 2 vuelven a dar 0 filas: nada quedó creado.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261202100000_inventory_damaged_buckets
   ```

5. Si fue el bloqueo, repite desde el paso 1 en un momento sin actividad. En cualquier otro caso, **no publiques el código** hasta resolver la causa. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien, con autorización, publica la rama en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar Render y Vercel

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma, y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.

## 7. Prueba de humo, en la cuenta de prueba

En la **cuenta de prueba** (ventana privada), nunca en la cuenta real. Usa el prefijo `HUMO`.

1. **Inventario.** Aparecen la tarjeta y el chip «Averiados». Crea «HUMO I-4» con costo 1.000 y registra una entrada de 5.
2. **Averiados.** En la ficha → Existencias, «Marcar averiado» 2 con motivo: Disponibles 3, Averiados 2. «Dar de baja» 1: antes de confirmar dice «Pérdida: $ 1.000». «Enviar al proveedor» 1 y «Vuelve del proveedor» 1: Disponibles 4.
3. **Devolución.** Vende 2 y entrégalas; en el detalle, devuelve 1 revendible y 1 dañada (el diálogo dice «lo dañado pasa a averiados»): Disponibles +1 y Averiados +1.
4. **Tarjeta.** «Averiados» muestra las unidades y «Pérdidas del mes: $ 1.000».
5. **Base de datos** (SQL Editor, solo lectura; sustituye el SKU si usaste otro):

   ```sql
   SELECT m.type, m.bucket, m.quantity, m."previousStock", m."resultingStock", m."transferId" IS NOT NULL AS traslado, m."lossTotal"
     FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId"
    WHERE i.sku = 'HUMO-I4' ORDER BY m."createdAt";
   ```

   Esperado: cada traslado en dos filas (una sale de su cubo y otra entra al otro), la baja `OUT` en `DAMAGED` con `lossTotal = 1000`, y la devolución dañada `IN` en `DAMAGED`. Repite la 5b: 0 filas.

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior (el código publicado antes funciona con el esquema nuevo).
