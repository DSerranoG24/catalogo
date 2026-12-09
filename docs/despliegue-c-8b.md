# Despliegue de C-8b

C-8b borra las tablas del catálogo antiguo. Se publica en **dos despliegues** (decisión del dueño del 09/12/2026). El plan inicial está en [despliegue de C-8, 5](despliegue-c-8.md#5-plan-de-c-8b-no-ejecutado), y el contrato en [Catálogo, 4.9](catalog-contract.md#49-tabla-products-antigua).

| Despliegue | Rama | Migración | Estado |
|---|---|---|---|
| 1. El código deja de usar las tablas antiguas | `c-8b-1` | No | Publicado: `main` en `3dbab4b`, Render y Vercel en verde (confirmado por el dueño el 09/12/2026) |
| 2. Migración que borra las tablas | `c-8b-2` | Sí | En pausa: antes va la fase de Inventario I-8 (decisión del dueño del 09/12/2026) |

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

## 4. Despliegue 2 (en pausa)

Se prepara en `c-8b-2`, sobre `main`, después de la fase I-8. Tendrá su propia sección en este documento: migración en una transacción con `lock_timeout` y comprobación de tablas vacías, consulta previa, `pg_dump`, `migrate status` y `migrate deploy`, comprobaciones posteriores, push justo después de migrar, y qué pasa con cada versión de la API.

**Pendientes añadidos para `c-8b-2` (09/12/2026):**
- La prueba del panel «ningún código llega en crudo» (`verify-order-conversion-ui.mjs`) debe incluir `ORDER_ITEM_NOT_INVENTORY` y `PRICE_REQUIRED`. Hoy el panel ya los traduce (`conversionFailure`), pero la prueba no los comprueba.
- La API manda en `message` una frase en español para `ORDER_ITEM_NOT_INVENTORY` y `PRICE_REQUIRED`, en lugar del código; `error` sigue llevando el código. El panel no cambia porque lee `error`.

Hecho comprobado en el despliegue 1: la API de `c-8b-1` funciona con la migración aplicada (`test:c-8b-code-postgres`). En cambio, una API anterior a C-8b **no** funciona sin las tablas: entre otras cosas lee `order_items` con todas sus columnas. Por eso el despliegue 1 debe estar *Live* antes de migrar, y después de migrar no se puede volver a una API anterior a C-8b.
