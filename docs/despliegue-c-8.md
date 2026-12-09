# Despliegue de C-8 y plan de C-8b

C-8 retira el código del catálogo antiguo. **No tiene migración**: las tablas antiguas siguen en la base hasta C-8b. Contrato: [Catálogo, 9 y 10](catalog-contract.md#9-fases).

## 1. Qué se retira en C-8

| Área | Qué se va | Qué responde ahora |
|---|---|---|
| Interruptor `STORE_SOURCE` | La variable y el código que leía `products` para la tienda | La tienda pública lee solo del inventario. Si la variable sigue en Render, se ignora |
| Productos del catálogo | `/products` (crear, editar, borrar, lista, edición masiva, fotos, importar y exportar Excel) y `/product-images` | 404 genérico (`ROUTE_NOT_FOUND`) |
| Categorías propias del catálogo | `/categories` | 404 genérico |
| Reseñas | Moderación (`/reviews`) y las rutas públicas `…/products/:slug/reviews` | 404 genérico |
| «Publicar en catálogo» | `GET`, `POST` y `PATCH /inventory/publications` | 404 (con sesión). Las fotos de las variantes (`/inventory/items/:id/images`) siguen |
| Destacados del catálogo antiguo | `GET /catalogs/:id/featured` (se marcaban con `PUT /products/:id`) | 404 (con sesión). Los destacados de la tienda siguen en `/store/featured` |
| Oferta antigua | `salePrice`, `saleStartsAt`, `saleEndsAt` y la cotización con `quoteToken` | La tienda usa la oferta de la variante (C-3). Una línea `{productId}` responde 409 `STORE_UPDATED` («Recarga la página») |
| Panel | Componentes de productos, importación, reseñas, categorías y «Publicar en catálogo» (sin pantalla desde C-6), y la plantilla `productos.xlsx` | Las direcciones `/dashboard/catalogos/…` redirigen a `/dashboard/catalogo` |
| Tienda pública | El bloque de reseñas de la ficha (solo salía en el formato antiguo) | Nada visible cambia: la tienda del inventario no tenía reseñas |
| Proxy del panel | Límites de 2 MiB para importar y para fotos de productos | Esas rutas usan el límite general |

**Se adapta:** las métricas de `/admin`. «Catálogos publicados» cuenta los catálogos activos y no archivados cuyo dueño tiene al menos una referencia visible en la tienda (la misma regla que la tienda, [contrato, 4.4](catalog-contract.md)). La respuesta añade `catalogs.visibleReferences`. «Cuentas con productos» cuenta las cuentas con alguna referencia en Inventario.

**Se queda hasta C-8b** (lee o borra filas que aún pueden existir):
- El cierre de cuenta borra `products`, `categories` e `"InventoryPublication"` del dueño.
- El borrado de catálogo cuenta y borra productos, fotos y reseñas antiguas.
- La limpieza de fotos huérfanas y la cola de borrado miran `product_images` y `categories` antes de borrar un archivo.
- Convertir un pedido en venta usa `order_items.productId → products.inventoryItemId` si la línea es anterior a C-4.
- El esquema del pedido acepta la línea `{productId}` para responder `STORE_UPDATED`, y el campo `quoteToken`, que se ignora.

## 2. Antes de publicar

1. El dueño ejecuta la consulta de solo lectura [verify-c-8-preflight.sql](sql/verify-c-8-preflight.sql) en Supabase y anota los resultados. C-8 se puede publicar con cualquier resultado; los números deciden C-8b.
2. Si `STORE_SOURCE` está definida en Render, se puede borrar después de publicar. Mientras exista no hace nada. El dueño revisó Render el 09/12/2026, antes de autorizar el push: no existía.
3. Merge `--ff-only` de `c-8` en `main` y push, con autorización del dueño. Render y Vercel despliegan a la vez.

## 3. Riesgos del despliegue simultáneo

Durante unos minutos conviven la API nueva con el frontend anterior, o al revés:

| Combinación | Qué pasa |
|---|---|
| API nueva, frontend anterior | La tienda, el carrito, los pedidos y el panel funcionan igual: el frontend anterior ya no llamaba a las rutas retiradas desde C-6. `/admin` ignora `visibleReferences` y muestra el número con la regla nueva bajo el texto anterior («con producto activo»). |
| Frontend nuevo, API anterior | Todo funciona. `/admin` no recibe `visibleReferences` y no muestra el número de referencias; «Catálogos publicados» sale con la regla anterior hasta que llega la API nueva. |
| Página de la tienda abierta antes de C-4 | Ya respondía `STORE_UPDATED`; sigue igual. |
| `STORE_SOURCE=legacy` en Render | Con la API anterior, la tienda leería `products` (vacía). Con la nueva se ignora. Comprobar que no está definida antes de publicar. |

No hay datos que migrar ni pasos que deshacer. Para volver atrás basta con desplegar el commit anterior.

## 4. Después de publicar

- Abrir la tienda pública, un detalle, el carrito y enviar un pedido de prueba si el dueño lo autoriza.
- `/admin`: «Catálogos publicados» debe coincidir con las tiendas que se ven con al menos un producto.
- Abrir `/dashboard/catalogos` en el navegador: debe llevar a `/dashboard/catalogo`.

## 5. Plan de C-8b (no ejecutado)

> **Desde el 09/12/2026 manda [despliegue-c-8b.md](despliegue-c-8b.md).** Esta sección queda como el plan original.

Una migración que borra las tablas del catálogo antiguo. Requiere que la consulta previa dé **0 filas** en `products`, `product_images`, `product_reviews`, `categories` e `"InventoryPublication"`, y 0 en la consulta 3 (pedidos sin convertir que dependen del producto antiguo).

**Orden dentro de una transacción, con `lock_timeout`:**
1. Comprobar que las cinco tablas están vacías; si no, `RAISE EXCEPTION` y no se toca nada.
2. `order_items`: quitar la clave foránea `productId → products` y la columna `productId` (las líneas conservan su copia: nombre, precio, cantidad, variante si la hay).
3. Quitar `"InventoryPublication"` (sus claves hacia `products`, `catalogs`, `users` e `inventory_items`).
4. Quitar `product_reviews` y `product_images`.
5. Quitar `products` (con `price`, `salePrice`, `saleStartsAt`, `saleEndsAt`, `inventoryItemId`; es decir, `Product.price` desaparece con la tabla).
6. Quitar `categories`.
7. Quitar los tipos enumerados que solo usaban esas tablas: `"ReviewStatus"` e `"InventoryPublicationStatus"`.

**Código de C-8b, en el mismo commit que la migración:**
- Quitar del esquema de Prisma `Product`, `ProductImage`, `ProductReview`, `Category`, `InventoryPublication` y sus relaciones en `User`, `Catalog`, `InventoryItem` y `OrderItem`.
- Cierre de cuenta, borrado de catálogo, huérfanos y cola de fotos: quitar las lecturas y borrados de esas tablas.
- Conversión de pedido a venta: quitar el camino `line.product?.inventoryItem`; una línea sin variante responde `ORDER_ITEM_NOT_INVENTORY`, como hoy cuando no hay producto.
- `order.schema`: decidir si la línea `{productId}` sigue respondiendo `STORE_UPDATED` (recomendado: sí, unos meses más; no lee ninguna tabla).

**Fuera de C-8b:** `inventory_workbooks` e `inventory_workbook_saves` siguen en uso por la API `/inventory/workbook` (fuera del bloque, contrato 11). `product_image_cleanup_tasks` sigue: es la cola de todos los archivos (inventario, banners, logos).

**Pruebas de C-8b:** un ensayo `test:c-8b-migration-postgres` con tablas vacías (aplica) y con una fila en cada tabla (falla completo sin tocar nada), y todas las suites existentes.

**Despliegue:** C-8b cambia el esquema. Como C-2 y C-7b: consulta previa, el dueño aplica con `prisma migrate deploy`, confirma con SQL y luego autoriza el push. Con la migración aplicada, la API de C-8 deja de funcionar en lo que aún lee esas tablas (cierre de cuenta, borrado de catálogo, huérfanos y la conversión de pedidos antiguos), así que **la migración y el código de C-8b se publican juntos y sin pausa**, o el código de C-8b se publica primero con lecturas tolerantes a tablas ausentes. Recomendado: lo segundo, en dos pasos.

**Decisiones del dueño (09/12/2026):**
- C-8b se publica en **dos despliegues**. Primero, sin migración, el código tolerante a que falten las tablas. Después, la migración y el código que ya no las nombra.
- En el **primer despliegue** se retiran también las rutas de catálogos que el panel no usa: `POST /catalogs`, `GET /catalogs/:id`, subir y borrar el logo (`POST`/`DELETE`), archivar, reactivar, el contador de pedidos y `DELETE /catalogs/:id`. Antes de borrarlas se comprueba de nuevo que ningún consumidor las llama, y la prueba de rutas retiradas de `app.test.ts` las añade.
- `dashboard-summary` usa una regla de visibilidad simplificada (sin precio ni foto). Se alinea con el módulo de elegibilidad de la tienda (`store-eligibility`) en un **commit propio** dentro de C-8b.
- El generador de OpenAPI desfasado y la dependencia sin uso `@supabase/server` quedan para la fase de mantenimiento **T-3**, fuera de C-8b.

Con C-8b aplicada y publicada, el bloque Catálogo queda cerrado.
