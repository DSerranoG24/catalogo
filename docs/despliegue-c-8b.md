# Despliegue de C-8b

C-8b borra las tablas del catálogo antiguo. Se publica en **dos despliegues** (decisión del dueño del 09/12/2026). El plan inicial está en [despliegue de C-8, 5](despliegue-c-8.md#5-plan-de-c-8b-no-ejecutado), y el contrato en [Catálogo, 4.9](catalog-contract.md#49-tabla-products-antigua).

| Despliegue | Rama | Migración | Estado |
|---|---|---|---|
| 1. El código deja de usar las tablas antiguas | `c-8b-1` | No | Publicado: `main` en `3dbab4b`, Render y Vercel en verde (confirmado por el dueño el 09/12/2026) |
| 2. Migración que borra las tablas | `c-8b-2` | Sí: `20261210200000_drop_legacy_catalog` | Preparado el 10/12/2026 sobre `main` (`5029a39`, con I-8 publicada). Sin aplicar ni publicar: sección 5 |

Consulta previa del dueño (09/12/2026, solo lectura): `products`, `product_images`, `product_reviews`, `categories` e `"InventoryPublication"` tienen 0 filas. `order_items` con `productId`: 0. `orders`: 0. `catalogs`: 1. `STORE_SOURCE` no existía en Render.

## 1. Despliegue 1: qué cambia

Ningún código lee ni escribe `products`, `categories`, `product_images`, `product_reviews`, `"InventoryPublication"` ni `order_items.productId`. La API funciona igual con esas tablas o sin ellas. Los modelos siguen en `schema.prisma` hasta el despliegue 2.

| Parte | Antes | Ahora |
|---|---|---|
| Conversión de pedido a venta | Leía la línea con todas sus columnas (incluida `productId`) y, sin variante, buscaba la variante del producto antiguo | Lee la línea con un `select` explícito (nombre, cantidad, precio, oferta, variante). Una línea sin variante responde `ORDER_ITEM_NOT_INVENTORY` |
| Borrado definitivo de catálogo (C-1b) | Contaba y borraba productos, fotos, categorías y reseñas antiguas | Cuenta y borra banners, pedidos y archivos (logo y banners). La vista previa devuelve `banners`, `orders` y `ordersWithSale` |
| Cierre de cuenta | Borraba publicaciones, productos y categorías antiguas | No las toca. El catálogo y el usuario se borran igual |
| Cola de archivos y huérfanos | Un archivo estaba «en uso» si lo nombraba una foto de producto o una categoría | Solo miran inventario, banners, logo de la tienda y «Mi negocio» |
| Informe `report-product-image-orphans` | Leía las páginas de fotos de producto y categorías | Lee las 4 fuentes que quedan |
| «Publica tu tienda» (Inicio) | SQL propio: tienda activa con alguna referencia sin ocultar | La regla de Catálogo (`store-eligibility`): precio mayor que 0, foto, sin ocultar, categoría visible. Commit propio |

**Rutas retiradas** (responden el 404 genérico, sin código en crudo):

- `POST /api/catalogs`
- `GET /api/catalogs/:id`
- `DELETE /api/catalogs/:id`
- `POST /api/catalogs/:id/logo`
- `DELETE /api/catalogs/:id/logo`
- `POST /api/catalogs/:id/archive`
- `POST /api/catalogs/:id/reactivate`
- `GET /api/catalogs/:id/order-count`

**Siguen:** `GET /api/catalogs`, `PUT /api/catalogs/:id`, los banners, `GET /api/catalogs/:id/deletion-preview` y `POST /api/catalogs/:id/delete-permanently`. La tienda se crea por `/store`, y el logo vive en «Mi negocio».

**Nadie llama a las rutas retiradas:**
- El panel publicado (`b2a2b27`) solo llama a `GET /catalogs`, `PUT /catalogs/:id`, banners, `deletion-preview` y `delete-permanently`. Se comprobó con `git grep` sobre `catalog-generator/app`, `components` y `lib`.
- `verify-retired-routes.mjs` (panel) falla si una llamada a `/catalogs…` no está en la lista de rutas vigentes o si `/catalogs/${id}` se usa con un método distinto de `PUT`.
- Dentro de la API solo las usaban pruebas (`catalog-theme.test`, `verify-catalog-theme`, `verify-c-2-migration` y `verify-owner-store`), que ahora crean la tienda con la función vigente o con Prisma.

**Guardas nuevas:**
- `src/legacy-catalog-models.test.ts` falla si un archivo de la API vuelve a usar los modelos antiguos. Detecta delegados de Prisma, dobles de prueba, tipos, importaciones, SQL sobre las tablas o los enums, y líneas de pedido con `productId`. Solo los ensayos de migraciones pasadas pueden escribir esas tablas con SQL.
- `test:c-8b-code-postgres` repite los flujos con las tablas presentes y después de borrarlas como lo hará el despliegue 2. Los flujos: tienda pública, pedido, cotización, cliente del pedido, conversión a venta, anonimizar y borrar pedidos, catálogo y banners, borrado definitivo, cola de archivos, huérfanos, `/admin`, Inicio y cierre de cuenta.

## 2. Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
|---|---|
| API nueva + panel anterior | Funciona. La vista previa del borrado ya no trae `products`, `photos`, `categories` ni `reviews`; el panel anterior solo mostraba esas filas si eran mayores que 0, así que no salen. El panel anterior no llama a ninguna ruta retirada |
| API anterior + panel nuevo | Funciona. El panel nuevo solo lee `orders`, `banners` y `ordersWithSale`, que la API anterior también devuelve |
| Página de la tienda abierta antes de C-4 | Sin cambios: una línea `{productId}` sigue respondiendo `STORE_UPDATED` |

No hay migración, así que no hay orden entre base y código.

## 3. Antes y después de publicar

**Antes:** el dueño autoriza el merge `--ff-only` de `c-8b-1` en `main` y el push.

**Después**, cuando Render y Vercel digan *Live*:
1. Entrar al panel. En Inicio, «Publica tu tienda» sale como hecho solo si la tienda está activa y Catálogo muestra al menos una referencia visible.
2. En Catálogo, abrir «Eliminar catálogo definitivamente» y **cancelar**: la vista previa muestra Pedidos y Banners, sin errores.
3. Abrir la tienda pública y el detalle de una referencia.
4. Anotar el hash publicado. El despliegue 2 no empieza hasta que esto esté hecho.

## 4. Despliegue 2: lo que quedaba pendiente

Se preparó en `c-8b-2`, sobre `main` (`5029a39`), después de la fase I-8. El procedimiento está en la sección 5.

**Pendientes añadidos el 09/12/2026, resueltos en `c-8b-2`:**
- La prueba del panel «ningún código llega en crudo» (`verify-order-conversion-ui.mjs`) incluye `ORDER_ITEM_NOT_INVENTORY` y `PRICE_REQUIRED` (400), con la API anterior (`message` = código) y con la nueva (una frase).
- La API manda en `message` una frase en español para esos dos códigos: «Uno o más productos del pedido no están vinculados al inventario. No se creó la venta.» y «Un producto del pedido no tiene precio configurado en Inventario. No se creó la venta.». `error` sigue llevando el código, que es lo que lee el panel (publicado y nuevo). Prueba: `order-conversion.controller.test.ts`.

Hecho comprobado en el despliegue 1: la API de `c-8b-1` funciona con la migración aplicada (`test:c-8b-code-postgres`). En cambio, una API anterior a C-8b **no** funciona sin las tablas: entre otras cosas lee `order_items` con todas sus columnas. Por eso el despliegue 1 debe estar *Live* antes de migrar, y después de migrar no se puede volver a una API anterior a C-8b.

## 5. Despliegue 2: runbook

Preparado el 10 de diciembre de 2026 para que el responsable aplique en producción la migración de C-8b y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| `20261210200000_drop_legacy_catalog` | Una transacción con `lock_timeout` de 5 s. Primero bloquea `products`, `product_images`, `product_reviews`, `categories`, `"InventoryPublication"` y `order_items` y comprueba que las cinco tablas están vacías y que ninguna línea de pedido tiene `productId`; si no, `RAISE EXCEPTION 'C8B_LEGACY_NOT_EMPTY'` y no toca nada. Después: quita la FK, el índice y la columna `order_items."productId"`; borra `"InventoryPublication"`, `product_reviews`, `product_images`, `products` y `categories` (con sus triggers de privacidad), y los tipos `"ReviewStatus"` e `"InventoryPublicationStatus"`. Por último, `guard_closed_catalog_write()` pierde las ramas de esas tablas; la regla para `catalogs`, `orders`, `catalog_banners` y `order_items` no cambia. |
| Se quedan | `catalogs`, `catalog_banners`, `orders`, `order_items` (con su copia: nombre, cantidad, precio, variante), `product_image_cleanup_tasks` (la cola de todos los archivos), `inventory_workbooks` e `inventory_workbook_saves`. |
| Código (`c-8b-2`) | `schema.prisma` sin `Product`, `ProductImage`, `ProductReview`, `Category`, `InventoryPublication`, sus enums ni `OrderItem.productId`. La API compila igual: desde el despliegue 1 ningún código los usaba. El mensaje en español de `ORDER_ITEM_NOT_INVENTORY` y `PRICE_REQUIRED` (sección 4). El panel solo cambia una prueba. |

**Requisitos:**
1. El despliegue 1 está publicado y *Live* (`main` en `3dbab4b` o después; hoy `5029a39`). Una API anterior a C-8b **no** funciona sin las tablas.
2. I-8a (`20261210100000_inventory_product_images`) está aplicada (consulta 5).

**Ensayos locales (10/12/2026, PostgreSQL 17 desechable):**
- `test:c-8b-migration-postgres`: aplica las 52 migraciones anteriores y siembra 2 tiendas, un banner y 2.000 pedidos con 10.000 líneas. Ejecuta la consulta previa del archivo de este runbook antes y después. Con una categoría, y después con un producto con foto, reseña y una línea de pedido que lo nombra, la migración **se niega entera**: no borra nada, la guarda no cambia, las consultas 2 y 3 muestran las filas, un segundo intento sin `resolve` da `P3009` y `migrate resolve --rolled-back` la deja lista para repetir. Vacías, aplica en **1,0 s** (con el proceso de Prisma): no queda ningún objeto antiguo, la huella y las filas de tiendas, banners, pedidos y líneas son idénticas, la guarda de cuenta cerrada sigue rechazando escrituras en la tienda, los pedidos y las líneas, no hay deriva frente a `schema.prisma` y un segundo `deploy` no hace nada.
- `test:c-8b-code-postgres`: los flujos de la tienda, pedidos, cotización, conversión, catálogo, banners, borrado definitivo, cola de archivos, huérfanos, `/admin`, Inicio y cierre de cuenta, con el código de `c-8b-2`, antes y después de **esta migración** (ya no con `DROP` a mano).
- **La API publicada con la migración aplicada:** el mismo `test:c-8b-code-postgres` con el cliente de Prisma generado desde el `schema.prisma` de `main` (`5029a39`, que aún tiene los modelos antiguos y `OrderItem.productId`): los 8 flujos pasan antes y después de la migración. Por eso la ventana entre migrar y publicar no rompe nada.
- Las 38 suites `test:*-postgres`: pasan 37. Falla `test:scheduled-postgres` (etapa `FIGURES_SUMMARY`), igual que en `main` (anotado en T-3). Se ajustaron tres ensayos de migraciones anteriores que aplican también las posteriores: `test:c-2-migration-postgres` (comprueba sus datos antes de aplicar C-8b, cuya ausencia de `products` rompía su consulta previa, y la deriva después; su huella ya no cuenta `order_items.productId`), `test:store-inventory-postgres` (ya no omite `productId`, que no existe en el cliente) y `test:i-8a-migration-postgres` (I-8a ya no es la última migración).

### 5.1 Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-c-8b-preflight.sql`](sql/verify-c-8b-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas. Ejecuta cada `SELECT` por separado.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos antiguos | 8 filas: 5 tablas, la columna `order_items.productId` y 2 tipos. | Menos de 8: alguien tocó el esquema a mano. **Detente** y avisa. |
| 2. Filas de las tablas antiguas | Todas 0 (como en la consulta del 09/12/2026). | La migración se negaría. **Detente** y avisa. No borres filas a mano. |
| 3. Líneas con producto antiguo | 0. | Igual que la 2. |
| 4. Guarda de cuenta cerrada | `menciona_tablas_antiguas = true`, `triggers = 8`. | Otra cifra: **detente** y avisa. |
| 5. Registro de Prisma | I-8a con `aplicada = true` y `revertida = false`; ninguna fila de C-8b. | Sin I-8a: aplica antes su [runbook](despliegue-i-8a.md). Con una fila de C-8b: alguien la aplicó o la intentó (5.4). |
| 6. Huella | Informativo: anota las siete cifras. | — |
| 7. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 5.2 Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra. Esta migración **borra** tablas: el volcado es la única forma de recuperarlas.

### 5.3 Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

Ten lista la autorización del push (5.5): la ventana entre este paso y la API nueva *Live* debe ser corta, aunque la API publicada (`5029a39`) ya funciona sin las tablas.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `c-8b-2` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261210200000_drop_legacy_catalog`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`. Sigue con 5.5 y vuelve después a las consultas de 5.6.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 5.4 Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Prisma no muestra el motivo: dice que la transacción se abortó («current transaction is aborted»). Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. Busca la causa con la consulta previa: filas en una tabla antigua (2), una línea de pedido con producto antiguo (3) o una transacción larga que agotó los 5 s de espera (7). El error exacto (`C8B_LEGACY_NOT_EMPTY: <tablas>` o `lock timeout`) queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 sigue dando 8 filas, la 4 `true` y 8, y la 6 las mismas cifras que antes.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261210200000_drop_legacy_catalog
   ```

5. Con filas en las tablas antiguas, **no** las borres: avisa, porque significa que algo las escribió después del despliegue 1. Con una transacción larga, espera y repite desde 5.1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5.5 Publicar el código

Solo después de que 5.3 termine bien y con autorización, publica la rama `c-8b-2` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

### 5.6 Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura), repite las consultas:

   | Consulta | Esperado después |
   | --- | --- |
   | 1 | 0 filas. |
   | 2 y 3 | Error «no existe la relación» / «no existe la columna»: es lo esperado. |
   | 4 | `menciona_tablas_antiguas = false`, `triggers = 4`. |
   | 5 | I-8a y C-8b con `aplicada = true` y `revertida = false`. |
   | 6 | Las mismas cifras, si nadie hizo pedidos ni ventas entre medias. |

4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - Inicio carga y «Publica tu tienda» se ve igual que antes.
   - Catálogo → «Eliminar catálogo definitivamente» → la vista previa muestra Pedidos y Banners; **cancela**.
   - La tienda pública y el detalle de una referencia abren; un pedido de prueba llega a Pedidos y se convierte en venta.

### 5.7 Volver atrás

- **Solo el código:** publica en `main` un SHA a partir de `3dbab4b` (por ejemplo `5029a39`). Ese código no usa las tablas y funciona sin ellas (comprobado en el despliegue 1).
- **Nunca** publiques un SHA anterior a `3dbab4b` con la migración aplicada: lee `order_items` con todas sus columnas y falla.
- **La migración:** no se revierte. Recuperar las tablas exige restaurarlas desde el volcado de 5.2 (sección 2.6 del runbook de Ventas); estaban vacías, así que no hay datos que perder.
