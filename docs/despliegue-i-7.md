# Runbook: Inventario v2 I-7, Vender con variantes, categorías, escáner y servicios (`20261205100000_service_lines`)

Preparado el 3 de diciembre de 2026 para que el responsable aplique en producción la migración de I-7 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Sigue la estructura del [runbook de I-6](despliegue-i-6.md) y reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2), el volcado manual (2.1 a 2.6) y la cuenta de prueba (7.0). Contrato: [sección 9.8](inventory-v2-contract.md#98-i-7-implementada-vender-con-variantes-categorías-escáner-y-servicios).

**Requisito:** I-6 (`20261204100000_warranties`) aplicada y su código publicado. La consulta 4 lo comprueba.

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261205100000_service_lines` | **Aditiva**, en una transacción con `lock_timeout` de 5 s. **No reescribe filas y no rellena nada.** Añade la columna nula `"SaleLine"."listPrice"` (solo metadatos) y la CHECK `SaleLine_list_price_check` (precio de lista y precio cobrado de 0 a 1e12 cuando hay precio de lista). Sustituye dos funciones de I-5a: `inventory_movement_unit_guard()` rechaza cualquier movimiento de un servicio e `inventory_unit_counters_check()` mantiene en 0 los tres contadores de un servicio. Las reglas de I-5a de esas funciones no cambian. |
| API (`catalog-api`) | Crear productos de tipo `SERVICE`; venderlos sin existencias ni movimientos; precio editable solo en servicios (`unitPrice` en la línea del borrador) guardado junto al precio de lista; `SERVICE_NO_STOCK` en entradas, salidas, ajustes y lotes; los servicios nunca cuentan como agotados ni como stock bajo; la búsqueda devuelve el tipo. |
| Frontend (`catalog-generator`) | Vender: una tarjeta por referencia con foto y rango de precio, fichas de variante («diseño · precio · disponibles»), chips de categoría, búsqueda con `GET /inventory/search`, lector de código exacto (código de barras, SKU o IMEI) y el precio editable del servicio con «Precio de lista $ X». Inventario: «Servicio» al agregar un producto, el chip «Servicios» y una ficha sin existencias. |

**Ensayo de la migración (3/12/2026)** en un clúster PostgreSQL 17 local desechable: `test:services-postgres` aplica las 47 migraciones anteriores, escribe con SQL los datos de la API publicada (dos dueños y **10 000 artículos con 100 000 movimientos** de un tercero), ejecuta esta misma consulta previa antes y después y aplica I-7 con `prisma migrate deploy` en **1,0 a 1,3 s** según la vuelta (incluye el proceso de Prisma). Comprueba: que no hay deriva frente a `schema.prisma`, el `INSERT` de la API publicada (línea sin `listPrice`) y sus movimientos manuales, la venta de un servicio sin existencias ni movimientos, el precio editado guardado junto al de lista, los rangos, la cancelación y la devolución, que un servicio nunca aparece agotado y el aislamiento entre cuentas. También pasan las suites PostgreSQL anteriores (ver [estado](estado.md)).

**Bloqueos:** `ALTER TABLE "SaleLine"` toma `ACCESS EXCLUSIVE` hasta el `COMMIT`, y validar la CHECK nueva recorre las líneas de venta. Mientras tanto esperan las ventas. Las dos funciones se sustituyen sin tocar sus triggers. Si otra transacción ocupa `"SaleLine"` más de 5 s, la migración falla sin cambios (paso 4). Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **El código publicado hoy funciona con el esquema nuevo:** su cliente de Prisma no conoce `listPrice` y sus líneas la dejan nula, lo que la CHECK admite. No puede crear servicios porque su API solo acepta `QUANTITY` y `UNIT`, así que las funciones sustituidas no cambian nada de lo que escribe. El ensayo lo comprueba con los `INSERT` y los movimientos que envía.
- **La API nueva necesita la migración:** su cliente lee y escribe `"SaleLine"."listPrice"` en cada venta. Sin la migración fallarían Vender e Historial.
- **El frontend nuevo con una API anterior** sigue funcionando: si `GET /inventory/products` respondiera 404, Vender volvería a `GET /inventory/items` (una tarjeta por artículo) y el lector solo reconocería IMEI. Se publican juntos con el push.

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
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:services-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-service-lines-preflight.sql`](sql/verify-service-lines-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado (la 6b va comentada porque solo sirve después de migrar).

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. CHECK `SaleLine_list_price_check` | 0 filas. | Ya existe y la migración fallaría completa: **no migres**. |
| 2. Columna `"SaleLine"."listPrice"` | 0 filas. | Igual que la 1. |
| 3. Funciones con la regla de servicios | `con_regla_de_servicios = 0`, `funciones = 2`. | Con `funciones` distinto de 2 falta I-5a: **detente**. Con la regla ya presente, alguien aplicó la migración o parte de ella (paso 4). |
| 4. Registro de Prisma | Dos filas, I-5a e I-6, con `aplicada = true` y `revertida = false`. Ninguna de I-7. | Sin I-6: **detente** y aplica antes el [runbook de I-6](despliegue-i-6.md). Con una fila de I-7: alguien la aplicó o la intentó (paso 4). |
| 5. Referencias de tipo SERVICE | `servicios = 0`. | La API publicada no las crea. Si hay alguna, **no migres** y avisa. |
| 6. Cada cubo frente al libro | 0 filas. | No impide la migración; anota solo los id y avisa. |
| 7. Volumen | Informativo: anota `articulos`, `movimientos` y `lineas_de_venta`. | — |
| 8. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

**Resultados del ensayo local** (producción tendrá otros volúmenes):

| Consulta | Antes | Después |
| --- | --- | --- |
| 1 | 0 filas | 1 fila (`SaleLine_list_price_check`) |
| 2 | 0 filas | 1 fila (`"SaleLine"."listPrice"`) |
| 3 | `con_regla_de_servicios = 0`, `funciones = 2` | `con_regla_de_servicios = 2`, `funciones = 2` |
| 4 | I-5a e I-6 aplicadas | I-5a, I-6 e I-7 aplicadas, ninguna revertida |
| 5 | `servicios = 0` | `servicios = 0` |
| 6 | 0 filas | 0 filas |
| 6b | — (comentada) | `lineas_con_precio_de_lista = 0`, `servicios_con_existencias = 0` (sin relleno) |
| 7 | `articulos = 10 000`, `movimientos = 100 000`, `lineas_de_venta = 0` | las mismas cifras |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama que se publicará activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261205100000_service_lines`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

`prisma:migrate:deploy` ejecuta `prisma migrate deploy`. Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite la consulta previa:
- **Consultas 1 y 2:** 1 fila cada una. **Consulta 3:** `con_regla_de_servicios = 2`.
- **Consulta 4:** I-5a, I-6 e I-7 aplicadas y no revertidas.
- **Consulta 5:** `servicios = 0`. **Consulta 6:** 0 filas.
- **Consulta 6b** (quita los `--`): `lineas_con_precio_de_lista = 0` y `servicios_con_existencias = 0`.
- **Consulta 7:** las mismas cifras que antes.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

La migración es una sola transacción (`BEGIN … COMMIT`): si falla, **no deja cambios parciales**.

1. `migrate deploy` muestra `P3018`. Un nuevo intento mostraría `P3009`: no reintentes a ciegas.
2. Causas esperables: `canceling statement due to lock timeout`; un objeto con el mismo nombre (consultas 1 y 2); un permiso insuficiente.
3. Confirma que las consultas 1 y 2 vuelven a dar 0 filas y la 3 `con_regla_de_servicios = 0`.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261205100000_service_lines
   ```

5. Si fue el bloqueo, repite desde el paso 1 en un momento sin actividad. En cualquier otro caso, **no publiques el código** hasta resolver la causa. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien, con autorización, publica la rama `i-7` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar Render y Vercel

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma, y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.

## 7. Prueba de humo, en la cuenta de prueba

En la **cuenta de prueba** (ventana privada), nunca en la cuenta real. Usa el prefijo `HUMO`.

1. **Servicio:** en Inventario, «Agregar producto» › «Servicio»: «HUMO Cambio de pantalla», SKU `HUMO-I7`, precio 80.000. El chip «Servicios» lo lista con «Sin existencias»; su pestaña Existencias dice que no lleva existencias.
2. **Vender con variantes:** una referencia con dos diseños aparece como una sola tarjeta con su rango de precio; «Elegir diseño» muestra las fichas y una toca agrega esa variante. Los chips de categoría filtran la rejilla.
3. **Lector:** escribe en el buscador de Vender el SKU o el código de barras exacto de un producto y pulsa Enter: se agrega sin más clics. Con un IMEI disponible se agrega ese equipo.
4. **Ticket mixto:** agrega «HUMO Cambio de pantalla», cambia su precio a 95.000 (debajo dice «Precio de lista $ 80.000»), súbelo a 3 unidades y cobra junto con un producto. El total es el del servidor.
5. **Base de datos** (SQL Editor, solo lectura; sustituye el SKU si usaste otro):

   ```sql
   SELECT l.sku, l.quantity, l."unitPrice", l."listPrice"
     FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" WHERE l.sku = 'HUMO-I7' ORDER BY s."createdAt" DESC LIMIT 3;
   SELECT count(*) AS movimientos FROM inventory_movements m JOIN inventory_items i ON i.id = m."itemId" WHERE i.sku = 'HUMO-I7';
   ```

   Esperado: la línea con `unitPrice = 95000` y `listPrice = 80000`, y `movimientos = 0`. Repite las consultas 6 y 6b: 0 filas y `servicios_con_existencias = 0`.

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior (el código publicado antes funciona con el esquema nuevo).
