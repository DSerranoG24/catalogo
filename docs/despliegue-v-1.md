# Runbook: Ventas V-1, precio rebajado con motivo en Vender (`20261206100000_sale_line_discount_reason`)

Preparado el 4 de diciembre de 2026 para que el responsable aplique en producción la migración de V-1 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Sigue la estructura del [runbook de I-7](despliegue-i-7.md) y reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2), el volcado manual (2.1 a 2.6) y la cuenta de prueba (7.0). Contrato: [sección 15 del contrato de ventas](sales-contract.md#15-precio-rebajado-con-motivo-v-1).

**Requisito:** I-7 (`20261205100000_service_lines`) aplicada y su código publicado. La consulta 3 lo comprueba.

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261206100000_sale_line_discount_reason` | **Aditiva**, en una transacción con `lock_timeout` de 5 s. **No reescribe filas y no rellena nada.** Añade dos columnas nulas a `"SaleLine"` (solo metadatos): `discountReason` (`VARCHAR(200)`) y `discountReasonCode` (`VARCHAR(30)`). Dos CHECK: `SaleLine_discount_reason_check` (el motivo tiene de 3 a 200 caracteres sin contar espacios de los extremos, solo en una línea con rebaja y nunca en un servicio) y `SaleLine_discount_reason_code_check` (el código es `NEGOTIATION`, `FREQUENT_CUSTOMER`, `PRODUCT_DETAIL` u `OTHER` y siempre va con su texto). **Ninguna regla exige el motivo:** las rebajas guardadas hasta hoy, y las que guarde la API publicada mientras se reemplaza, quedan sin él. |
| API (`catalog-api`) | `PATCH /sales/:id` acepta `finalUnitPrice` por línea de producto y lo convierte en `unitDiscount = precio de lista − precio final` (`unitDiscount` directo sigue valiendo). Toda rebaja de un producto exige motivo (`DISCOUNT_REASON_REQUIRED`); un precio final mayor que el de lista, `PRICE_ABOVE_LIST`; en un servicio, `DISCOUNT_NOT_FOR_SERVICE`. Bajo el costo de referencia se acepta, con el aviso `BELOW_COST` en `warnings` (también en `GET /sales/:id`). |
| Frontend (`catalog-generator`) | Vender: el precio de cada producto se toca para escribir el «Precio final», con el motivo obligatorio (chips rápidos y «Otro» con texto) y el aviso naranja «Por debajo del costo ($ X)». Sustituye al desplegable «Descuento por unidad». Detalle de la venta: la rebaja y su motivo por línea. Historial: «Con rebaja». |

**Ensayo de la migración (4/12/2026)** en un clúster PostgreSQL 17 local desechable: `test:price-cut-postgres` aplica las 48 migraciones anteriores, escribe con SQL **20 000 líneas de venta** de la API publicada (4 000 con descuento y sin motivo), ejecuta esta misma consulta previa antes y después y aplica V-1 con `prisma migrate deploy` en **0,9 s** (incluye el proceso de Prisma). Comprueba: que no hay deriva frente a `schema.prisma`; el `INSERT` de la API publicada con descuento y sin motivo, que sigue pasando, y ese borrador confirmado y entregado; el precio final convertido en rebaja con su motivo copiado en la línea; el motivo obligatorio; el precio por encima del de lista; el aviso de costo; los servicios como en I-7; las reglas de la base; el reintento idempotente; los mensajes HTTP en español y el aislamiento entre cuentas. También pasan las suites PostgreSQL anteriores (ver [estado](estado.md)).

**Bloqueos:** `ALTER TABLE "SaleLine"` toma `ACCESS EXCLUSIVE` hasta el `COMMIT`, y validar las dos CHECK nuevas recorre las líneas de venta. Mientras tanto esperan las ventas. Si otra transacción ocupa `"SaleLine"` más de 5 s, la migración falla sin cambios (paso 4). Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **El código publicado hoy funciona con el esquema nuevo:** su cliente de Prisma no conoce las dos columnas y sus líneas las dejan nulas, lo que las CHECK admiten, también con descuento. El ensayo lo comprueba con el `INSERT` que envía.
- **La API nueva necesita la migración:** su cliente lee las dos columnas en cada venta. Sin la migración fallarían Vender e Historial.
- **Ventana del despliegue** (Render y Vercel no quedan *Live* en el mismo segundo, y una pestaña abierta conserva el frontend anterior hasta recargar):
  - Frontend nuevo con la API anterior: las ventas sin rebaja funcionan; **una rebaja** responde «Revisa los datos de la venta» (la API anterior no conoce `finalUnitPrice`) hasta que Render quede *Live*.
  - Frontend anterior con la API nueva: las ventas sin descuento funcionan; un descuento por el desplegable antiguo responde `DISCOUNT_REASON_REQUIRED` (el frontend anterior no conoce el código y muestra un error genérico). Basta con recargar la página.
  - Por eso conviene desplegar cuando no se esté vendiendo.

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
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:price-cut-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-sale-line-discount-reason-preflight.sql`](sql/verify-sale-line-discount-reason-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado (la 4b va comentada porque solo sirve después de migrar).

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. CHECK de la línea | 0 filas. | Ya existe alguna y la migración fallaría completa: **no migres**. |
| 2. Columnas `discountReason` y `discountReasonCode` | 0 filas. | Igual que la 1. |
| 3. Registro de Prisma | Una fila, I-7, con `aplicada = true` y `revertida = false`. Ninguna de V-1. | Sin I-7: **detente** y aplica antes el [runbook de I-7](despliegue-i-7.md). Con una fila de V-1: alguien la aplicó o la intentó (paso 4). |
| 4. Descuentos guardados | Informativo: anota `lineas_con_descuento`. `lineas_descuento_mayor_que_precio = 0`. | Con `lineas_descuento_mayor_que_precio` distinto de 0, la CHECK de 20261124100000 no está: **detente** y avisa. |
| 5. Volumen | Informativo: anota `ventas` y `lineas_de_venta`. | — |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

**Resultados del ensayo local** (producción tendrá otros volúmenes):

| Consulta | Antes | Después |
| --- | --- | --- |
| 1 | 0 filas | 2 filas (`SaleLine_discount_reason_check`, `SaleLine_discount_reason_code_check`) |
| 2 | 0 filas | 2 filas (`discountReason`, `discountReasonCode`) |
| 3 | I-7 aplicada | I-7 y V-1 aplicadas, ninguna revertida |
| 4 | `lineas_con_descuento = 4 000`, `lineas_descuento_mayor_que_precio = 0` | las mismas cifras |
| 4b | — (comentada) | `lineas_con_motivo = 0` (sin relleno) |
| 5 | `ventas = 20 000`, `lineas_de_venta = 20 000` | las mismas cifras |
| 6 | 0 filas | 0 filas |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama que se publicará activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261206100000_sale_line_discount_reason`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

`prisma:migrate:deploy` ejecuta `prisma migrate deploy`. Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite la consulta previa:
- **Consultas 1 y 2:** 2 filas cada una.
- **Consulta 3:** I-7 y V-1 aplicadas y no revertidas.
- **Consulta 4:** las mismas cifras que antes. **Consulta 4b** (quita los `--`): `lineas_con_motivo = 0`.
- **Consulta 5:** las mismas cifras que antes.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

La migración es una sola transacción (`BEGIN … COMMIT`): si falla, **no deja cambios parciales**.

1. `migrate deploy` muestra `P3018`. Un nuevo intento mostraría `P3009`: no reintentes a ciegas.
2. Causas esperables: `canceling statement due to lock timeout`; un objeto con el mismo nombre (consultas 1 y 2); un permiso insuficiente.
3. Confirma que las consultas 1 y 2 vuelven a dar 0 filas.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261206100000_sale_line_discount_reason
   ```

5. Si fue el bloqueo, repite desde el paso 1 en un momento sin actividad. En cualquier otro caso, **no publiques el código** hasta resolver la causa. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien, con autorización, publica la rama `v-1` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar Render y Vercel

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma, y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.

## 7. Prueba de humo, en la cuenta de prueba

En la **cuenta de prueba** (ventana privada), nunca en la cuenta real. Usa el prefijo `HUMO`.

1. **Producto:** en Inventario, «HUMO Estuche», SKU `HUMO-V1`, precio 65.000 y costo 50.000, con 3 en existencias.
2. **Rebaja con motivo rápido:** en Vender, agrega «HUMO Estuche» y toca «$ 65.000 c/u». Escribe 60.000: aparece «$ 65.000 → $ 60.000 · rebaja $ 5.000». «Aplicar» sin motivo dice «Elige el motivo de la rebaja.». Elige «Negociación con el cliente» y aplica: la línea muestra la rebaja y «Motivo: Negociación con el cliente»; el total es $ 60.000.
3. **Precio sobre la lista:** escribe 70.000 y aplica: el editor lo rechaza.
4. **Bajo el costo con «Otro»:** escribe 45.000: aparece en naranja «Por debajo del costo ($ 50.000)». Elige «Otro», escribe «HUMO prueba de motivo» y aplica: se guarda y el aviso sigue bajo la línea; no bloquea el cobro.
5. **Cobra y entrega.** En Historial la venta dice «Con rebaja» y su detalle muestra «$ 65.000 → $ 45.000 · rebaja $ 20.000» y «Motivo: HUMO prueba de motivo».
6. **Base de datos** (SQL Editor, solo lectura):

   ```sql
   SELECT l.sku, l."unitPrice", l."unitDiscount", l."lineTotal", l."discountReason", l."discountReasonCode"
     FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" WHERE l.sku = 'HUMO-V1' ORDER BY s."createdAt" DESC LIMIT 3;
   ```

   Esperado: `unitPrice = 65000`, `unitDiscount = 20000`, `lineTotal = 45000`, `discountReason = 'HUMO prueba de motivo'`, `discountReasonCode = 'OTHER'`. La consulta 4b cuenta ahora esa línea.

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior (el código publicado antes funciona con el esquema nuevo).
