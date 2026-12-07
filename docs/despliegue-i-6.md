# Runbook: Inventario v2 I-6, garantías vendidas y reclamos (`20261204100000_warranties`)

Preparado el 4 de diciembre de 2026 para que el responsable aplique en producción la migración de I-6 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Sigue la estructura del [runbook de I-5a](despliegue-i-5a.md) y reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2), el volcado manual (2.1 a 2.6) y la cuenta de prueba (7.0). Contrato: [sección 9.7](inventory-v2-contract.md#97-i-6-implementada-garantías-vendidas-y-reclamos).

**Requisito:** I-5a (`20261203100000_inventory_units`) aplicada y su código (I-5b) publicado. La consulta 3 lo comprueba.

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261204100000_warranties` | **Aditiva**, en una transacción con `lock_timeout` de 5 s. **No reescribe filas y no rellena nada**: las ventas entregadas antes de I-6 no tienen garantía registrada. Crea el tipo `WarrantyClaimStatus`; 3 tablas (`sale_line_warranties`, `warranty_claims`, `warranty_claim_events`) con sus índices y FK compuestas por dueño; la columna `inventory_movements.warrantyClaimId` (nula) con su índice y su FK; 4 CHECK nuevas; sustituye 5 CHECK (origen y referencias del libro, cubo, acciones de equipos y liberaciones de equipos de venta); 4 funciones y 6 triggers. Valida las CHECK sustituidas sobre todas las filas del libro, los eventos de equipos y los equipos de venta. |
| API (`catalog-api`) | Garantía escrita al entregar; reclamos (abrir, cambiar, rechazar, cerrar); garantías y reclamos en el detalle de la venta; filtro «Con reclamo abierto»; la garantía en la búsqueda por IMEI. |
| Frontend (`catalog-generator`) | «Garantía y reclamos» en el detalle de la venta, garantía por línea y por equipo, el filtro en Historial y la venta y garantía de un equipo vendido en Inventario. |

**Ensayo de la migración (4/12/2026)** en un clúster PostgreSQL 17 local desechable: `test:warranties-postgres` aplica las 46 migraciones anteriores, escribe con SQL los datos de la API publicada (dos dueños y **10 000 artículos con 100 000 movimientos** de un tercero), ejecuta esta misma consulta previa antes y después y aplica I-6 con `prisma migrate deploy` en **1,1 a 1,4 s** según la vuelta (proceso de Prisma incluido). Comprueba: sin deriva frente a `schema.prisma`, el `INSERT` de la API publicada, la garantía al entregar, los reclamos en y fuera de plazo, los cambios por IMEI y por cantidad, el cambio sin existencias, el rechazo, los reintentos, que no se crea venta ni pago, las reglas de la base de datos y el aislamiento. También pasan las suites PostgreSQL anteriores (ver [estado](estado.md)).

**Bloqueos:** `ALTER TABLE` sobre `inventory_movements`, `inventory_unit_events` y `sale_line_units` toma `ACCESS EXCLUSIVE` hasta el `COMMIT`; validar las CHECK sustituidas recorre esas tablas. Las FK nuevas toman `SHARE ROW EXCLUSIVE` sobre `"Sale"`, `"SaleLine"`, `inventory_units` y `users`. Mientras tanto esperan las ventas, los movimientos y los equipos. Si otra transacción ocupa alguna más de 5 s, la migración falla sin cambios (paso 4). Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **El código publicado hoy funciona con el esquema nuevo:** su cliente de Prisma no conoce las tablas nuevas ni `warrantyClaimId`; lo que escribe (movimientos `MANUAL`, `INVENTORY_BATCH` y `SALE`, eventos de equipos, devoluciones y cancelaciones de equipos) sigue cumpliendo las CHECK sustituidas, que solo añaden casos. Sus entregas no escriben garantía, como hoy. El ensayo lo comprueba con los `INSERT` que envía.
- **La API nueva necesita la migración:** su cliente lee las garantías en cada venta y las escribe al entregar. Sin la migración fallarían Vender e Historial.
- El frontend nuevo usa la API nueva; con una API anterior las garantías y los reclamos no aparecen. Se publican juntos con el push.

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
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:warranties-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-warranties-preflight.sql`](sql/verify-warranties-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado (la 5c va comentada: es solo para después).

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos que crea la migración | 0 filas. | Algún objeto ya existe y la migración fallaría completa: **no migres**. |
| 2. Columna `inventory_movements.warrantyClaimId` | 0 filas. | Igual que la 1. |
| 3. Registro de Prisma | Tres filas: I-1, I-4 e I-5a, `aplicada = true` y `revertida = false`. Ninguna de I-6. | Sin I-5a: **detente** y aplica antes el [runbook de I-5a](despliegue-i-5a.md). Con fila de I-6: alguien la aplicó o la intentó (paso 4). |
| 4. Filas incompatibles | `incompatibles = 0`. | Un origen, una acción de equipo o una liberación desconocidos harían fallar la migración sin cambios. **No migres** y avisa. |
| 5. Cada cubo frente al libro | 0 filas. | No impide la migración; anota solo los id y avisa. |
| 5b. Variantes UNIT frente a sus equipos | 0 filas. | Igual que la 5. |
| 6. Volumen | Informativo: anota `articulos`, `movimientos`, `ventas` y `entregadas`. | — |
| 7. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

**Resultados del ensayo local** (producción tendrá otros volúmenes):

| Consulta | Antes | Después |
| --- | --- | --- |
| 1 | 0 filas | 23 filas: 5 `constraint`, 4 `function`, 4 `index`, 3 `table`, 6 `trigger`, 1 `type` |
| 2 | 0 filas | 1 fila (`inventory_movements.warrantyClaimId`) |
| 3 | I-1, I-4 e I-5a aplicadas | I-1, I-4, I-5a e I-6 aplicadas, ninguna revertida |
| 4 | `incompatibles = 0` | `incompatibles = 0` |
| 5 y 5b | 0 filas | 0 filas |
| 5c | — (comentada) | `garantias = 0`, `reclamos = 0`, `movimientos_de_garantia = 0` (sin relleno) |
| 6 | `articulos = 10 001`, `movimientos = 100 001`, `ventas = 0`, `entregadas = 0` | las mismas cifras |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama que se publicará activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261204100000_warranties`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

`prisma:migrate:deploy` ejecuta `prisma migrate deploy`. Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite la consulta previa:
- **Consulta 1:** **23 filas**: 5 `constraint`, 4 `function`, 4 `index`, 3 `table`, 6 `trigger` y 1 `type`.
- **Consulta 2:** 1 fila. **Consulta 3:** I-1, I-4, I-5a e I-6 aplicadas y no revertidas.
- **Consulta 4:** `incompatibles = 0`. **Consultas 5 y 5b:** 0 filas.
- **Consulta 5c** (quita los `--`): `garantias = 0`, `reclamos = 0`, `movimientos_de_garantia = 0`.
- **Consulta 6:** las mismas cifras que antes.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

La migración es una sola transacción (`BEGIN … COMMIT`): si falla, **no deja cambios parciales**.

1. `migrate deploy` muestra `P3018`. Un nuevo intento mostraría `P3009`: no reintentes a ciegas.
2. Causas esperables: `canceling statement due to lock timeout`; un objeto con el mismo nombre (consultas 1 y 2); una fila incompatible (consulta 4); un permiso insuficiente.
3. Confirma que las consultas 1 y 2 vuelven a dar 0 filas.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261204100000_warranties
   ```

5. Si fue el bloqueo, repite desde el paso 1 en un momento sin actividad. En cualquier otro caso, **no publiques el código** hasta resolver la causa. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien, con autorización, publica la rama `i-6` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar Render y Vercel

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma, y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.

## 7. Prueba de humo, en la cuenta de prueba

En la **cuenta de prueba** (ventana privada), nunca en la cuenta real. Usa el prefijo `HUMO`.

1. **Garantía:** a «HUMO I-6» (por cantidad) ponle 30 días de garantía y existencias; véndelo con «Cobrar y entregar». En el detalle, la línea dice «En garantía hasta dd/mm/aaaa» (hoy + 30). Una variante con 0 días dice «Sin garantía».
2. **Reclamo y cambio:** «Reclamo de garantía» sobre esa línea, con motivo; «Cambiar por otro igual». En Inventario, «HUMO I-6» tiene 1 averiado más y 1 disponible menos. La venta no cambia de total ni de pagos.
3. **Fuera de plazo:** un reclamo sobre la línea sin garantía pide la confirmación y el motivo. Recházalo con motivo y ciérralo.
4. **Historial:** «Con reclamo abierto» muestra solo las ventas con un reclamo en curso.
5. **Base de datos** (SQL Editor, solo lectura; sustituye el SKU si usaste otro):

   ```sql
   SELECT m.origin, m.type, m.bucket, m.quantity, m."warrantyClaimId" IS NOT NULL AS con_reclamo, m."saleId"
     FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId"
    WHERE i.sku = 'HUMO-I6' AND m.origin = 'WARRANTY' ORDER BY m."createdAt";
   ```

   Esperado: dos filas `WARRANTY`, una `IN` en `DAMAGED` y otra `OUT` en `AVAILABLE`, ambas con reclamo y sin venta. Repite las consultas 5 y 5b: 0 filas.

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior (el código publicado antes funciona con el esquema nuevo).
