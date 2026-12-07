# Runbook: Catálogo C-2, esquema del bloque (`20261207100000_catalog_block_schema`)

Preparado el 7 de diciembre de 2026 para que el responsable aplique en producción la migración de C-2 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6). Contrato: [Catálogo, 4.2 a 4.8](catalog-contract.md).

**Requisitos:**
1. La migración es la de la rama `c-2` con el trigger `item_commercial_terms_offer_guard` (decisión del dueño del 7/12/2026: el precio de lista puede bajar hasta la oferta).
2. V-1 (`20261206100000_sale_line_discount_reason`) está aplicada (consulta 6).
3. Ningún dueño tiene más de un catálogo, contando los archivados (consulta 2).
4. C-1b está en `main` (`79d0283`) y desplegada: es el código con el que convive la migración hasta el push.

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261207100000_catalog_block_schema` | Una transacción con `lock_timeout` de 5 s. **Referencias:** `storeHidden` (todas las existentes quedan ocultas; las nuevas, visibles) y `featuredAt`. **Precio de la variante:** `offerPrice`, `offerStartsOn` y `offerEndsOn`, con un CHECK y un trigger (la oferta es menor que el precio de lista al crearla o cambiarla; bajar después el precio de lista se permite), y la versión del precio sube también al cambiar la oferta. **Línea de venta:** `offerApplied`. **Tablas nuevas y vacías:** `store_category_settings` y `business_profiles`. **`catalogs`:** un catálogo por dueño. **Pedidos:** `total`, `unitPrice` y `subtotal` pasan de `integer` a `bigint`; las líneas ganan `inventoryItemId`, `productRefId`, `variantLabel` y `offerApplied`, con un trigger que comprueba el dueño. No borra columnas ni copia datos. |
| API (`catalog-api`) | Sin rutas ni reglas nuevas. Los importes de los pedidos viajan como texto (tabla siguiente). |
| Frontend (`catalog-generator`) | Pedidos y el mensaje de WhatsApp del carrito aceptan los importes como texto o como número. |

**Respuestas que cambian de tipo** (de número a texto):

| Ruta | Campos |
| --- | --- |
| `GET /api/orders/catalog/:catalogId` | `orders[].total`, `orders[].items[].unitPrice` y `orders[].items[].subtotal` |
| `POST /api/public/catalogs/:publicId/orders` | `order.total`, `order.items[].unitPrice` y `order.items[].subtotal` |

La cotización del carrito (`…/quote`) y los productos públicos siguen con números. El PDF de la cotización no cambia. Las líneas de las ventas (`/sales`, `convert-to-sale`) añaden `offerApplied: false`.

**Un efecto visible:** quien ya tenga un catálogo no puede crear otro, aunque el primero esté archivado. La API responde 400 con «No se pudo crear el catálogo». El asistente «Crear tienda» llega en C-6.

**Ensayo local (7/12/2026, PostgreSQL 17):** `test:c-2-migration-postgres` aplica las 49 migraciones anteriores, escribe 5 001 referencias, 5 000 precios, una venta y 3 pedidos (uno de 2 147 483 647) y aplica C-2 en **1,0 s** (incluye el proceso de Prisma). Todas las filas anteriores quedan idénticas, con sus versiones y fechas. Cada regla rechaza sus casos inválidos. Con dos catálogos de un mismo dueño la migración falla sin dejar cambios.

**Bloqueos:** hasta el `COMMIT` esperan las ventas, el inventario y los pedidos. `integer` → `bigint` reescribe `orders` y `order_items`, que deberían estar vacías. Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **La API publicada hoy funciona con el esquema nuevo.** Se comprobó con el cliente de Prisma de `main`: crea y lee pedidos sobre las columnas `bigint` y los recibe como números, también por encima del límite de `integer`.
- **La API nueva necesita la migración.** Sin ella fallarían Inventario, Vender, Historial y Pedidos.
- **API nueva con el frontend anterior** (una pestaña abierta o Vercel aún sin terminar): Pedidos y el mensaje de WhatsApp muestran «$45000» en vez de «$45.000». El importe es correcto y nada falla. Se arregla al recargar.
- **Frontend nuevo con la API anterior:** sin diferencias.
- Sin catálogos no se pueden crear pedidos, así que el riesgo real durante el despliegue es casi nulo. **No crees la tienda nueva hasta terminar el paso 6.**

## 0. Preparación (sin tocar producción)

```powershell
git status                          # limpio, en la rama c-2
git fetch origin
git log --oneline origin/main..c-2  # lo que se va a publicar
cd catalog-api;          npm.cmd ci; npm.cmd run build; npm.cmd test
cd ..\catalog-generator; npm.cmd ci; npm.cmd run lint; npm.cmd run build; npm.cmd test
```

Opcional, con un clúster local de prueba (nunca producción):

```powershell
cd catalog-api; npm.cmd run build
$env:ALLOW_LOCAL_DB_TESTS = "1"
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:c-2-migration-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-c-2-preflight.sql`](sql/verify-c-2-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado (7b y 8b van comentadas porque solo sirven después de migrar).

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Catálogos, productos, pedidos y líneas | 0 en las cuatro. | **Detente** y avisa: el plan supone que los catálogos antiguos ya están borrados. La migración conservaría las filas, pero hay que saber por qué siguen ahí. |
| 2. Dueños con más de un catálogo | 0 filas. | La migración fallaría. El dueño elimina los que sobren desde la app; no los borres con SQL. |
| 3. Tablas, reglas, índices, funciones y triggers | 0 filas. | Ya existe alguno y la migración fallaría: **no migres**. |
| 4. Columnas nuevas | 0 filas. | Igual que la 3. |
| 5. Tipos de los importes | 3 filas `integer`. | **Detente** y avisa. |
| 6. Registro de Prisma | Una fila, V-1, con `aplicada = true` y `revertida = false`. | Sin V-1: aplica antes el [runbook de V-1](despliegue-v-1.md). Con una fila de C-2: alguien la aplicó o la intentó (paso 4). |
| 7. Referencias que quedarán ocultas | Informativo: anota `referencias`. | — |
| 8. Huella de ventas y precios | Informativo: anota las seis cifras. | — |
| 9. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `c-2` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261207100000_catalog_block_schema`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite las consultas y quita los `--` de 7b y 8b:

| Consulta | Esperado después |
| --- | --- |
| 1 y 2 | Lo mismo que antes. |
| 3 | 16 filas: 2 tablas, 7 reglas, 3 índices, 2 funciones y 2 triggers. |
| 4 | 10 filas. `storeHidden` y los dos `offerApplied` no admiten nulos y tienen `false` por defecto. |
| 5 | 3 filas `bigint`. |
| 6 | V-1 y C-2 con `aplicada = true` y `revertida = false`. |
| 7 y 7b | `ocultas` = las `referencias` anotadas en el paso 1; `destacadas = 0`. `visibles` solo cuenta las creadas después de migrar. |
| 8 y 8b | 8: las cifras anotadas, si nadie vendió ni cambió el inventario entre medias. 8b: cuatro ceros. |

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. En el ensayo mostró `current transaction is aborted, commands ignored until end of transaction block`, sin la causa ni un código `P`. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. Busca la causa con la consulta previa: un dueño con dos catálogos (2), un objeto que ya existe (3 y 4) o una transacción larga que agotó los 5 s de espera (9). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que las consultas 3 y 4 dan 0 filas y que la 5 sigue en `integer`.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261207100000_catalog_block_schema
   ```

5. Resuelta la causa, repite desde el paso 1. Si no la encuentras, **no publiques el código**. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización, publica la rama `c-2` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - Inventario abre y muestra los mismos productos y precios.
   - Crea «HUMO Forro», SKU `HUMO-C2`, precio 45.000 y 2 en existencias. En Vender, agrégalo: cobra $ 45.000.
   - Si la cuenta no tiene catálogo, crea uno, agrega un producto de 45.000 y haz un pedido desde su tienda. Pedidos y el mensaje de WhatsApp muestran «$45.000».
   - Intenta crear un segundo catálogo: «No se pudo crear el catálogo».
   - Elimina el catálogo de prueba con «Eliminar catálogo definitivamente».
4. **SQL Editor** (solo lectura): repite 7b. `visibles` cuenta «HUMO Forro».

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior, que funciona con el esquema nuevo.
