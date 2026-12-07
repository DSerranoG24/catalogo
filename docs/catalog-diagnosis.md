# Diagnóstico del catálogo (C-0)

Fecha: 07/12/2026. Rama `c-0`, sobre `main` en `f44092a`. Solo documentación: no cambia código, esquema ni datos. En `main` desde `506dfdd`.

**Manda el [contrato del Catálogo](catalog-contract.md)**, aprobado por el dueño el 07/12/2026. Sus decisiones responden las [preguntas de la sección 12](#12-preguntas-para-el-dueño) y **su numeración de fases (sección 9) sustituye a la de la sección 10** de este documento. Cambia, entre otras cosas, el interruptor (uno global, no por cuenta), los catálogos actuales (se borran, no se migran) y el asistente (ya no hace falta). Este documento queda como descripción del punto de partida. Donde las secciones 5 a 12 nombran una fase desde C-2, usan la numeración antigua.

**C-1 está publicada** (`74dfc4d`). El texto de abajo describe el código anterior a C-1; la columna «Corrección» de la sección 4 dice qué cambió.

Sirve para escribir el contrato del bloque de Catálogo. Describe lo que existe, lo compara con las 12 decisiones del dueño y propone la migración y las fases. Las tablas y columnas nuevas que aparecen aquí son **propuestas**.

Cómo leer las afirmaciones:

- **[Reproducido]**: comprobado ejecutando el código actual contra un PostgreSQL 17 local y desechable.
- **[Leído]**: deducido del código, sin ejecutarlo.
- No se consultó producción. Los volúmenes son sintéticos; la [consulta de la sección 3.3](#33-consulta-previa-para-el-dueño) da los reales.

## 1. Resumen

1. **La tienda y el inventario casi seguro no están unidos en producción.** «Publicar en catálogo» falla siempre, desde su primera versión (20/11/2026), y ninguna otra ruta enlaza un producto con un artículo. Lo normal será encontrar productos que **solo existen en el catálogo**. El asistente de la decisión 8 no es un caso aparte: es la migración principal.
2. **La tienda no es una lectura del inventario.** Aun con el enlace, el nombre, la descripción, la marca, la categoría y la oferta salen de copias en `products`.
3. **La tienda actual no aguanta 6.000 variantes.** Tarda 1,4 s en preparar la respuesta, pesa 8 MB y pide 6.400 firmas de imagen por visita. La lectura propuesta, paginada por referencia, tarda unos 31 ms y pesa unos 9 KB antes de añadir las URL firmadas de las fotos.
4. **Una oferta puede tumbar la tienda entera.** Si el precio del inventario baja hasta el de la oferta, la tienda responde 500, incluso con la oferta vencida.
5. **El stock exacto es público hoy**, en el catálogo y en la cotización del carrito. Contradice la decisión 5.
6. **`Product.price` no necesita pasar a BigInt.** Deja de leerse. Los que deben ampliarse son los importes del pedido.

## 2. Mapa de lo que existe

### 2.1 Tablas y campos

| Tabla | Campos que importan | Quién escribe | Quién lee |
|---|---|---|---|
| `catalogs` (identidad del negocio) | `name`, `description`, `logoUrl`, `nit`, `phone`, `whatsappPhone`, `whatsappMessage`, `address`, `businessHours`, `email`, `mapUrl`, redes, `quotationTerms` | Panel: ajustes del catálogo (`PUT /catalogs/:id`, logo aparte) | Tienda, SEO y Open Graph (nombre, descripción, logo), WhatsApp, cotización (copia al emitir; el logo es siempre el actual) |
| `catalogs` (tienda) | `slug`, `publicId`, `template`, `themePreset`, `layoutPreset`, `active`, `archivedAt`, `quotationCounter` | Panel; el contador, al emitir la cotización | Tienda, pedidos, cotización, Inicio (`hasPublishedCatalog`), métricas de administración |
| `categories` | `name`, `slug`, `imageUrl`, `position`, `active`, por catálogo | Panel, importador del catálogo | Tienda, filtro `?category=<id>`, destino de banners |
| `products` (ficha) | `name`, `description`, `brand`, `model`, `specs`, `sku`, `slug`, `categoryId` | Editor, importador, carga por fotos, acciones masivas, publicación desde el inventario | Tienda, SEO, cotización del carrito, pedido (copia el nombre), panel |
| `products` (precio y stock) | `price` INT, `salePrice` INT, `saleStartsAt`, `saleEndsAt`, `stock` | Los mismos | Tienda y carrito. Con enlace al inventario, `price` y `stock` se ignoran; **la oferta no** |
| `products` (presentación) | `active`, `featured`, `needsCompletion`, `inventoryItemId` | Panel; `inventoryItemId`, solo la publicación | Tienda (`active`, `featured`), conversión del pedido (`inventoryItemId`) |
| `product_images` | `url` (ruta en Storage), `alt`, `position`; varias por producto | Editor y carga por fotos | Tienda, si el artículo no tiene foto principal; Open Graph |
| `InventoryPublication` | `status`, `titleOverride`, `descriptionOverride`, `priceOverride` INT, `version`; une **una variante**, un catálogo y un producto | Panel de la ficha de inventario | Tienda: **solo** `priceOverride`. Título y descripción se copian a `products` |
| `product_reviews` | `rating`, `comment`, `displayName`, `status`, por producto | Visitante (alta), panel (moderación) | Ficha pública (20 últimas aprobadas), panel |
| `catalog_banners` | `imagePath`, `title`, `subtitle`, `linkType`, `linkValue`, `position`; hasta 3 | Panel | Tienda. `linkValue` guarda el id del producto o la categoría **sin clave foránea** |
| `orders`, `order_items` | Sección 7 | Tienda (alta), panel (estado, privacidad), conversión | Panel, cotización, Ventas, Inicio |
| `inventory_products` (referencia) | `name`, `kind`, `categoryId`, `brand`, `description`, `primaryImageId`, `status` | Inventario | Inventario y Vender. **La tienda no la lee** |
| `inventory_items` (variante) | `name`, `sku`, `stock`, `minimumStock`, atributos, `condition`, `barcode`, `searchKey` | Inventario, ventas, garantías | Vender. La tienda solo lee `stock` |
| `item_commercial_terms` | `unitSalePrice` y `referenceUnitCost` BIGINT, `version` | Inventario | Vender, conversión y tienda (`unitSalePrice`). Sin columnas de oferta |
| `InventoryItemImage` | `storagePath`, `isPrimary`, `position`, por variante | Panel de publicación | Tienda: solo la principal. Inventario |
| `inventory_categories` | `name` (80, única por dueño), `icon`, `position` | Inventario | Inventario y Vender. Sin imagen, slug ni visibilidad |

No existen una tabla de datos del negocio, un catálogo principal, ofertas en el inventario ni la presentación de categorías por catálogo.

### 2.2 Lectores y escritores

| Consumidor | Qué hace hoy | Archivo |
|---|---|---|
| Lectura pública | Trae **todos** los productos activos con sus relaciones, sin paginar, y firma cada imagen con una llamada a Storage | [catalog.repository.ts](../catalog-api/src/repositories/catalog.repository.ts), [public-catalog.controller.ts](../catalog-api/src/controllers/public-catalog.controller.ts) |
| Cotización del carrito | Pública y anónima. Bloquea productos y artículos `FOR UPDATE`; el token incluye el stock | [cart-quote.ts](../catalog-api/src/services/cart-quote.ts) |
| Alta del pedido | Repite la cotización, compara el token y copia las líneas | [order.repository.ts](../catalog-api/src/repositories/order.repository.ts) |
| Conversión a venta | Busca la variante por `order_items.productId → products.inventoryItemId` (el enlace **actual**) | [sale.service.ts](../catalog-api/src/services/sale.service.ts) |
| Cotización en PDF | Copia los datos del vendedor del catálogo al emitir; líneas de `order_items` | [quotation-issue.repository.ts](../catalog-api/src/repositories/quotation-issue.repository.ts), [quotations.md](quotations.md) |
| Editor, importador, fotos y acciones masivas | Escriben nombre, precio, stock, oferta y categoría en `products` **sin mirar** si está enlazado | [product.service.ts](../catalog-api/src/services/product.service.ts), [product-import.md](product-import.md), [product-photos.md](product-photos.md), [product-bulk.md](product-bulk.md) |
| Página de tienda, ficha, Open Graph y carrito | Cada una lee el catálogo **completo**. El filtro, la búsqueda, el orden y la paginación (20) ocurren en el navegador | [public-catalog.server.ts](../catalog-generator/lib/public-catalog.server.ts), [PublicCatalogPage.tsx](../catalog-generator/components/public/PublicCatalogPage.tsx) |
| Carrito guardado | `sessionStorage`, por id de producto del catálogo | [public-cart.mjs](../catalog-generator/lib/public-cart.mjs) |
| SEO | Canonical por `publicId` y `slug`. El sitemap no incluye tiendas | [public-seo.md](../catalog-generator/docs/public-seo.md) |
| Cierre de cuenta | Limpia de Storage solo las carpetas de los catálogos | [account-closure.service.ts](../catalog-api/src/services/account-closure.service.ts) |
| Panel | `/dashboard/catalogos` (lista, alta y espacio de trabajo con productos, pedidos, reseñas y ajustes). «Ajustes» apunta a `/dashboard/cuenta` | [CatalogWorkspace.tsx](../catalog-generator/components/catalogs/CatalogWorkspace.tsx), [CatalogSettings.tsx](../catalog-generator/components/catalogs/CatalogSettings.tsx) |

### 2.3 De dónde sale cada dato en la tienda

| Dato | Producto solo del catálogo | Producto enlazado | Debe salir de |
|---|---|---|---|
| Nombre, descripción, marca | `products` | `products` (copia del momento de publicar) | Referencia |
| Precio | `products.price` | `priceOverride` o `unitSalePrice` | Variante |
| Oferta | `products` | `products` | Variante |
| Categoría | `categories` | `categories` | Referencia |
| Fotos | `product_images` | La principal de la variante; si no hay, `product_images` | Variantes y foto principal de la referencia |
| Existencias | `products.stock` (dato suelto, sin movimientos) | `inventory_items.stock` | Variante |
| Visibilidad | `products.active` | `products.active`. No mira `status`, el tipo ni si la referencia está archivada | Regla de la sección 6.2 |

## 3. Cuántos datos hay

### 3.1 Datos sintéticos de la medición

Diez cuentas: dos con 2.000 referencias y 6.000 variantes, y ocho con 500 y 1.500. Cada cuenta tiene un catálogo y todas las variantes publicadas con el modelo actual.

| Tipo | Total | De la cuenta medida |
|---|---:|---:|
| Cuentas y catálogos | 10 | 1 |
| Referencias | 8.000 | 2.000 (40 servicios) |
| Variantes, con precio y una foto cada una | 24.000 | 6.000 |
| Publicaciones | 24.000 | 6.000 |
| — con título propio | 2.366 | ≈ 600 |
| — con descripción propia | 1.190 | ≈ 300 |
| — con precio propio | 1.895 | ≈ 480 |
| Productos con oferta | 1.471 | ≈ 360 |
| Productos solo del catálogo, con 2 fotos | 400 | 200 |
| Categorías del catálogo / del inventario | 200 / 200 | 20 / 20 |
| Reseñas | 7.353 | ≈ 1.850 |
| Pedidos / líneas | 50.000 / 100.000 | 5.000 / 10.000 |

Las cifras con «≈» se estiman a partir del porcentaje usado al cargar. Las proporciones son inventadas: sirven para medir, no para describir el negocio.

### 3.2 Límites actuales por tipo

50 líneas por pedido y 99 unidades por línea; 5 destacados (se ven con 3 o más); 3 banners; 500 filas por archivo del importador y 50 por lote. No hay límite de productos por catálogo.

### 3.3 Consulta previa para el dueño

Es de solo lectura y no devuelve datos personales. Se probó en local con los datos anteriores (0,2 s). **La ejecuta el dueño**; su resultado decide cuánto trabajo tienen C-4 y C-6.

```sql
SELECT 'cuentas con más de un catálogo sin archivar' AS dato, count(*) AS total FROM (SELECT "userId" FROM catalogs WHERE "archivedAt" IS NULL GROUP BY 1 HAVING count(*) > 1) c
UNION ALL SELECT 'cuentas con nombre o NIT distinto entre catálogos', count(*) FROM (SELECT "userId" FROM catalogs WHERE "archivedAt" IS NULL GROUP BY 1 HAVING count(DISTINCT (btrim(name), coalesce(nit, ''))) > 1) c
UNION ALL SELECT 'productos del catálogo', count(*) FROM products
UNION ALL SELECT 'productos enlazados al inventario', count(*) FROM products WHERE "inventoryItemId" IS NOT NULL
UNION ALL SELECT 'solo del catálogo, con SKU que existe en el inventario', count(*) FROM products p JOIN catalogs c ON c.id = p."catalogId" WHERE p."inventoryItemId" IS NULL AND EXISTS (SELECT 1 FROM inventory_items i WHERE i."userId" = c."userId" AND upper(btrim(i.sku)) = upper(btrim(p.sku)))
UNION ALL SELECT 'publicaciones', count(*) FROM "InventoryPublication"
UNION ALL SELECT 'publicaciones con título, descripción o precio propio', count(*) FROM "InventoryPublication" WHERE "titleOverride" IS NOT NULL OR "descriptionOverride" IS NOT NULL OR "priceOverride" IS NOT NULL
UNION ALL SELECT 'productos con oferta vigente o futura', count(*) FROM products WHERE "saleEndsAt" > now() AT TIME ZONE 'UTC'
UNION ALL SELECT 'tiendas que fallarían por la oferta (4.1)', count(DISTINCT p."catalogId") FROM products p JOIN item_commercial_terms t ON t."itemId" = p."inventoryItemId" LEFT JOIN "InventoryPublication" b ON b."productId" = p.id WHERE p.active AND p."salePrice" >= coalesce(b."priceOverride"::bigint, t."unitSalePrice")
UNION ALL SELECT 'productos con modelo', count(*) FROM products WHERE btrim(model) <> ''
UNION ALL SELECT 'productos con especificaciones', count(*) FROM products WHERE specs IS NOT NULL AND specs::text NOT IN ('null', '{}', '[]')
UNION ALL SELECT 'categorías del catálogo con imagen', count(*) FROM categories WHERE "imageUrl" IS NOT NULL
UNION ALL SELECT 'nombres de categoría de más de 80 caracteres', count(*) FROM categories WHERE length(btrim(name)) > 80
UNION ALL SELECT 'reseñas', count(*) FROM product_reviews
UNION ALL SELECT 'referencias activas con precio y foto, no servicios', count(*) FROM inventory_products r WHERE r.status = 'ACTIVE' AND r.kind <> 'SERVICE' AND EXISTS (SELECT 1 FROM inventory_items i JOIN item_commercial_terms t ON t."itemId" = i.id WHERE i."productId" = r.id AND t."unitSalePrice" > 0) AND EXISTS (SELECT 1 FROM inventory_items i JOIN "InventoryItemImage" m ON m."inventoryItemId" = i.id WHERE i."productId" = r.id);
```

Si «publicaciones» da 0, no hay sobrescrituras que retirar y la lista de diferencias de la sección 6.3 solo compara los productos que se enlacen por SKU o nombre.

## 4. Fallos actuales encontrados

Ninguno se corrigió en C-0. La sección 10 dice en qué fase se resuelve cada uno. Los de C-1 se detallan en [4.A](#4a-qué-corrige-c-1).

| # | Fallo | Estado | Efecto | Corrección |
|---|---|---|---|---|
| 4.1 | La tienda responde 500 si un producto enlazado tiene una oferta igual o mayor que el precio vigente del inventario. **También si la oferta ya venció**: el precio se valida antes de mirar las fechas | [Reproducido] | Bajar un precio en Inventario puede apagar toda la tienda. El carrito sí tolera el caso | C-1 |
| 4.2 | `POST /inventory/publications` falla siempre: el servicio pasa `operationId` a Prisma, que no tiene ese campo. La prueba unitaria usa un doble que lo acepta | [Reproducido] | No se puede publicar desde el inventario. La transacción se deshace y no queda un producto suelto | Oculto en C-1; se retira en C-8 |
| 4.3 | «Publicar» y «Despublicar» no envían `operationId`, que el esquema exige | [Reproducido] el rechazo del esquema | Aunque se corrija 4.2, no se podría cambiar el estado | Oculto en C-1; se retira en C-8 |
| 4.4 | Las reseñas de un catálogo archivado siguen siendo públicas y admiten altas: la tienda da 404, pero la ruta de reseñas responde | [Reproducido] la lectura; [Leído] el alta | Archivar no retira todo el contenido | C-1 |
| 4.5 | El stock exacto sale en `GET /public/catalogs/:publicId` y en `/quote`; el carrito muestra «Disponibilidad actual: N unidades» | [Reproducido] en el catálogo; [Leído] en la cotización y el carrito | Cualquiera puede seguir las ventas del negocio | A medias en C-1: el carrito ya no muestra el número. Las respuestas lo conservan hasta C-4 |
| 4.6 | Cambiar solo el estado de una publicación borra el título propio en `products`, aunque la publicación lo conserva | [Reproducido] | El nombre de la tienda cambia sin aviso | Pendiente |
| 4.7 | Se ven en la tienda: una referencia archivada, una publicación `UNPUBLISHED` y un servicio, si `products.active` es verdadero | [Reproducido] | Contradice las decisiones 6 y 7 | Pendiente |
| 4.8 | Un producto enlazado con precio mayor que 2.147.483.647 desaparece de la tienda sin aviso | [Reproducido] | Decisión 12 | Pendiente |
| 4.9 | Una venta en el local invalida la cotización abierta de un comprador, porque el token incluye el stock | [Reproducido] | `QUOTE_CHANGED` aunque el precio sea el mismo | C-1 |
| 4.10 | La cotización pública espera a las ventas: con un artículo bloqueado 800 ms, tardó 813 ms. El bloqueo es mutuo: cotizar también frena a Vender | [Reproducido] la espera de la cotización | Visitantes anónimos compiten con la caja | C-1, en la cotización. El alta del pedido conserva sus bloqueos |
| 4.11 | Convertir un pedido con oferta pide confirmar una «diferencia de precio», porque compara con el precio sin oferta | [Reproducido] | Aviso falso en cada pedido con oferta | Pendiente |
| 4.12 | Borrar un producto publicado choca con la clave foránea de la publicación | [Reproducido] | Error en el panel | Pendiente |
| 4.13 | El cierre de cuenta no limpia `<userId>/inventory/…`, donde están las fotos del inventario. Borrar una foto del inventario tampoco borra su archivo | [Leído] | Quedan archivos de una cuenta cerrada. El bloque de Catálogo lo agrava, porque **todas** las fotos pasarán ahí | C-1 |
| 4.14 | El servidor de Vercel lee la API por los visitantes y el límite es de 120 lecturas cada 15 minutos por IP | [Leído], sin comprobar en producción | Varios visitantes pueden compartir el cupo y recibir «no disponible» | Pendiente |
| 4.15 | **Encontrado en C-1.** Si existe una publicación de inventario, el cierre de cuenta se atasca al borrar productos y catálogos: sus claves foráneas son `RESTRICT` | [Reproducido] en C-1b | Era latente, porque publicar nunca funcionó (4.2) | C-1b: el cierre borra las publicaciones antes que los productos. Reproducido primero con `test:catalog-deletion-postgres` |

### 4.A Qué corrige C-1

- **4.1, causa de la caída.** La oferta se guarda en `products`, pero el precio de un producto enlazado viene del inventario. Si ese precio bajaba hasta la oferta, la validación lanzaba un error antes de mirar las fechas, y un solo producto hacía fallar la respuesta entera. Ahora una oferta que ya no rebaja **se ignora**: se muestra y se cobra el precio del inventario. La tienda, el carrito y el pedido usan la misma función (`getPublicProductPricing`).
- **Fotos.** La tienda pide las firmas por lotes. Si falta un archivo en Storage, se omite esa foto y no falla la página. Si Storage no responde, la tienda sigue respondiendo 500.
- **4.4.** Las reseñas de un catálogo archivado no se leen ni se crean.
- **4.5.** La API añade `availability` (`AVAILABLE`, `LOW` u `OUT`) al catálogo y a la cotización. El carrito dice «Disponible», «Últimas unidades» o «Agotado». Un agotado se puede seguir pidiendo. `LOW` usa la regla actual del inventario: mínimo mayor que 0 y existencias iguales o menores. El umbral definitivo (2 si no hay mínimo) llega en C-4, con el retiro del número ([contrato, 4.5](catalog-contract.md)).
- **4.9 y 4.10.** La cotización lee una instantánea sin bloquear filas, y su token ya no depende de las existencias.
- **4.13.** El cierre recorre también `<userId>/inventory` y borra las filas de esas fotos; los artículos se conservan. La revisión de cada cinco minutos limpia además las cuentas cerradas antes de C-1. Quitar una foto en Inventario borra su archivo si nadie más lo usa.
- **Sin migración.** Ensayo: `npm.cmd run test:public-store-postgres` ([pruebas](testing.md)).

## 5. Las 12 decisiones frente a lo que hay

### 5.1 Contradicciones y huecos, con propuesta

| Decisión | Hoy | Hueco o contradicción | Propuesta |
|---|---|---|---|
| **1. Una sola fuente** | Solo el precio y el stock se heredan, y solo con enlace | Cuatro herramientas del catálogo (editor, importador, fotos y acciones masivas) escriben en `products`. Además, `model` y `specs` no tienen destino en el inventario | La tienda deja de leer `products`. El editor pasa a ser un enlace a la ficha de Inventario. El importador del catálogo se retira en favor del de Inventario. `model` y `specs`: pregunta 3 |
| **2. Por referencia** | Una publicación por variante y una ficha por producto | Tres diseños de un forro son hoy tres productos, con tres URL, reseñas y destacados distintos | Tabla `catalog_listings` (catálogo, referencia, slug, oculto, destacado, orden). La ficha elige la variante con `?variante=<id>`. Las reseñas pasan a la referencia |
| **3. Categorías del inventario** | Dos juegos de categorías sin relación | Las del catálogo tienen imagen, la tienda la usa y el inventario no la tiene. El nombre admite 100 caracteres en el importador y 80 en el inventario | `catalog_category_settings` (oculta, orden). Imagen: pregunta 4 |
| **4. Ofertas en el inventario** | Oferta en `products`, con hora. Vender no la conoce | (a) `PRICE_CHANGED` compara la **versión** de los términos, y una oferta empieza o vence sin cambiar la versión. (b) Un pedido convertido a borrador con un precio aceptado distinto del vigente sería rechazado siempre si solo se comparara el precio. (c) V-1 exige motivo para toda rebaja y la oferta no lo necesita. (d) `SaleLine.listPrice` identifica a los servicios y no se puede reutilizar | Sección 5.2 |
| **5. Sin número de existencias** | Número exacto en dos respuestas y en el carrito | El umbral de stock bajo usa `minimumStock`, que vale 0 por defecto: «Últimas unidades» no saldría nunca | La API devuelve `AVAILABLE`, `LOW` u `OUT`, nunca un número. Umbral: pregunta 5. Los agotados se pueden seguir pidiendo; el límite de 99 por línea no depende del stock |
| **6. Publicación automática** | Publicar es manual y nace en borrador | «Productos nuevos» no dice qué pasa con el inventario que ya existe: activarlo todo publicaría de golpe artículos que el dueño nunca quiso mostrar | La visibilidad se **calcula** (precio, foto, activa y no oculta). Lo existente sin publicar nace oculto; lo creado después del cambio nace visible. Pregunta 2 |
| **7. Servicios fuera** | Un servicio enlazado se ve | El [contrato v2, 5.3](inventory-v2-contract.md) dice «Un servicio puede publicarse sin stock» | Manda la decisión del dueño y el contrato del bloque corrige esa frase. El filtro por tipo va en la consulta, no en el interruptor |
| **8. Asistente** | No existe | Por el fallo 4.2, casi todo el catálogo sería «solo catálogo». El mismo producto puede estar **también** en el inventario sin enlace: pasarlo con un clic lo duplicaría | El asistente ofrece primero **Vincular** (mismo SKU; si no, nombre parecido) y después **Crear**. Nunca vincula solo por nombre sin confirmación |
| **9. «Mi negocio»** | Todo vive en cada catálogo. No hay recibo propio, solo un texto de WhatsApp | Con varios catálogos hay varios nombres, NIT y logos. Faltan por ubicar correo, mapa, descripción, mensaje de WhatsApp y condiciones de cotización | Tabla `business_profiles`, una fila por cuenta. Preguntas 1 y 10, y sección 6.4 |
| **10. Catálogo principal** | Todos son iguales | Falta la marca, y decidir qué pasa al archivar el principal | `catalogs.isPrimary` con un índice único parcial por dueño. Archivar el principal exige elegir otro si queda alguno activo. Un catálogo secundario empieza con todo oculto |
| **11. IMEI al convertir** | Funciona: la conversión pide las unidades de cada variante `UNIT` | La variante se averigua por el producto enlazado **en el momento de convertir**. Con publicación por referencia, el pedido no diría qué variante se pidió | `order_items.inventoryItemId` guarda la variante pedida. `planUnitPicks` y `UNITS_REQUIRED` ya trabajan por variante y cantidad: **no cambian**. El comprador nunca ve ni elige un IMEI |
| **12. BigInt** | `Product.price`, la oferta, `orders.total` y los importes de `order_items` son INT | Cambiar `products` sería trabajo perdido. Los pedidos sí limitan: un total mayor que 2.147.483.647 se rechaza | Sección 6.5 |

### 5.2 Precio vigente y ofertas

**Dónde vive.** `item_commercial_terms` añade `salePrice` (BIGINT), `saleStartsAt` y `saleEndsAt`, con una CHECK: las tres o ninguna, `0 < salePrice < unitSalePrice` e inicio anterior al fin. Con esa CHECK, bajar el precio hasta la oferta se rechaza al guardar en Inventario (`OFFER_ABOVE_PRICE`), y el fallo 4.1 deja de ser posible. El cambio masivo de precio, los lotes INV1 y la hoja deben responder ese error por fila.

**Una sola función.** `effectivePrice(terms, now)` calcula el precio en la API. La usan la tienda, la cotización, el pedido, la conversión, el buscador de Vender, el guardado del borrador y la confirmación. `now` es el reloj del servidor, uno por petición. El listado paginado necesita la misma regla en SQL: una prueba con PostgreSQL debe comparar las dos.

**Fechas.** Se guardan instantes en UTC. El panel pide fechas: la oferta empieza a las 00:00 de Bogotá del primer día y termina a las 00:00 del día siguiente al último (fin exclusivo, como hoy). Las ofertas migradas conservan su hora.

**Línea de venta.** Dos columnas nuevas en `SaleLine`:

- `regularUnitPrice`: el precio normal cuando se aplicó una oferta; nulo si no hubo. `unitPrice` sigue siendo el precio antes de la rebaja de V-1, así que los totales no cambian de fórmula. La oferta no pide motivo; una rebaja adicional, sí.
- `checkedUnitPrice`: el precio vigente que se vio al guardar la línea.

**`PRICE_CHANGED`.** Al confirmar se compara `checkedUnitPrice` con el precio vigente de ese momento. Así se detecta una oferta que empezó o venció, y un pedido con un precio aceptado distinto no queda bloqueado. Las líneas anteriores, sin `checkedUnitPrice`, siguen comparando la versión.

Hoy también se rechaza un cambio de **costo**, porque sube la versión. El contrato debe decidir si eso se conserva. Se recomienda releer el costo al confirmar, sin rechazar la venta.

**Conversión del pedido.** Se compara el precio del pedido con el precio **vigente**, no con el normal. Si son iguales, no hay aviso (fallo 4.11). Si la oferta venció después del pedido, se mantiene el diálogo actual de diferencia de precio y el dueño decide.

### 5.3 Documentos que hay que corregir

| Documento | Dice | Debe decir |
|---|---|---|
| [inventory-v2-contract.md](inventory-v2-contract.md), 5.3 | Un servicio puede publicarse sin stock | Los servicios no aparecen en la tienda (**corregido en C-1**) |
| [inventory-v2-contract.md](inventory-v2-contract.md), 3.3 | El catálogo guarda solo el orden y la visibilidad de las categorías | Añadir qué pasa con la imagen (pregunta 4) |
| [decisiones.md](decisiones.md) | Sin caché persistente pública | Se mantiene al principio. Si se añade caché, sus límites son los de la sección 8.3 |
| [quotations.md](quotations.md) | Los datos del vendedor y el logo salen del catálogo | Salen de «Mi negocio»; lo ya emitido conserva su copia |

## 6. Plan de migración

Principios:

- **Todo es aditivo hasta la última fase.** `products`, `categories`, `product_images` e `InventoryPublication` no se borran mientras algo las lea: los pedidos, las reseñas y las URL antiguas dependen de `products`.
- **El cambio se hace por cuenta**, con un interruptor del servidor: `business_profiles.storeSource`, `LEGACY` o `INVENTORY`. Hasta que el dueño termina el asistente, su tienda sigue como hoy. Las ofertas del inventario solo existen con `INVENTORY`, para que valgan igual en la tienda y en Vender desde el primer momento.
- **Volver atrás** (de `INVENTORY` a `LEGACY`) es posible mientras no haya ofertas ni pedidos nuevos por variante. Después, los problemas se corrigen hacia delante.

### 6.1 Categorías

1. Agrupar las `categories` de cada dueño por nombre normalizado (sin tildes, mayúsculas ni espacios repetidos). Comparar también con las categorías que ya existen en el inventario: si una coincide, se usa esa.
2. Crear las que falten en `inventory_categories`. El índice único actual ignora mayúsculas, pero **no tildes**: «Audífonos» y «Audifonos» pueden existir a la vez, así que la fusión la hace el proceso y no el índice. Un nombre de más de 80 caracteres entra en la lista de revisión; no se recorta solo.
3. Crear `catalog_category_settings` con el orden de cada catálogo y `hidden` si la categoría estaba inactiva.
4. Asignar la categoría a la referencia:
   - si no tiene y todos sus productos enlazados coinciden, se asigna;
   - si ya tiene una, **se respeta la del inventario**;
   - si los productos difieren entre sí, va a la lista de revisión.
5. Guardar la correspondencia entre categoría antigua y nueva, para traducir los banners y los enlaces `?category=<id>` ya compartidos.

### 6.2 Publicaciones, visibilidad y productos solo del catálogo

`catalog_listings` tiene una fila por catálogo y referencia. Un producto se ve cuando se cumple todo:

- catálogo activo y sin archivar, y cuenta abierta;
- referencia activa, del mismo dueño y que no sea un servicio;
- fila no oculta y categoría no oculta;
- al menos una variante con precio mayor que 0;
- al menos una foto.

Solo se muestran las variantes con precio. Una variante sin foto propia usa la de la referencia.

La fila del catálogo principal la crea un **trigger** al insertar la referencia, no el servicio. Las referencias nacen por varias rutas (alta, lotes INV1, hoja y el trigger 1:1 de I-1) y una ruta olvidada dejaría productos sin publicar. Es el mismo criterio que ya usa `inventory_item_v2_guard`.

**Asistente**, por producto solo del catálogo:

| Caso | Acción propuesta | Qué se hace |
|---|---|---|
| Mismo SKU que una variante | Vincular | Se enlaza y las diferencias pasan a la lista de 6.3 |
| Nombre parecido, sin SKU igual | Elegir entre vincular y crear | Nunca automático |
| Sin parecido | Crear | Referencia y variante con nombre, marca, descripción, precio, SKU (o uno generado) y categoría; fotos copiadas |
| `needsCompletion`, sin precio | Completar primero | Queda en la lista |

- **Existencias.** `products.stock` no tiene movimientos detrás. La variante nace con 0. El asistente ofrece, marcada aparte, la opción «cargar también las existencias del catálogo», que crea un movimiento con motivo y sigue el orden de bloqueo de [Agents.md](../Agents.md). Es la propuesta de [I-0, 4.4](inventory-v2-diagnosis.md) y no cambia la política de inventario.
- **«Pasar todos»** trabaja por tandas, con un recibo por producto. Repetirlo no duplica nada.
- **Varias variantes.** El asistente crea referencias de una sola variante. Unir «Forro azul» y «Forro rojo» usa «Agrupar», que ya existe en Inventario.
- **Celulares.** Un producto que se vende por IMEI no puede recibir existencias sin sus IMEI: se crea con 0 y las unidades se registran en Inventario.
- **Fotos.** Se **copian** de `<catalogId>/…` a `<userId>/inventory/<itemId>/…`. Moverlas rompería la tienda antigua y las páginas abiertas. Antes hay que corregir el fallo 4.13.
- **Ocultos.** Un producto inactivo entra oculto.

### 6.3 Sobrescrituras y ofertas: la lista para el dueño

La lista se calcula en el servidor, por variante y campo, y solo muestra diferencias:

| Campo | Valor de la tienda | Valor del inventario | Al elegir «tienda» |
|---|---|---|---|
| Nombre | `products.name` (lo que se ve) | Nombre de la referencia | Cambia la referencia. **Cambia también en Vender**, y la lista lo avisa. Si hay varias variantes, solo se puede elegir un nombre |
| Descripción | `products.description` | Descripción de la referencia | Se copia. El límite es 2.000; `descriptionOverride` admite 5.000, así que un texto más largo se edita antes |
| Precio | `priceOverride` o, si el producto se acaba de vincular, `products.price` | `unitSalePrice` | Nueva versión de términos, con el bloqueo de la cuenta |
| Oferta vigente o futura | `products.salePrice` y fechas | Ninguna | Se guarda la elección y se copia a la variante **al cambiar de origen**. Si no es menor que el precio elegido, el dueño la corrige o la descarta. Las vencidas no se copian |
| Categoría | La de 6.1 | Categoría de la referencia | Cambia la referencia |

- **Valor por defecto:** el del inventario, que ya es el que cobra Vender. Si dos catálogos difieren, la lista muestra ambos y marca el principal.
- **Acción por lotes:** «Usar el inventario en todos» y «Usar la tienda en todos», por campo.
- **Registro:** cada elección se guarda (`catalog_migration_choices`: producto, campo, valor anterior, valor elegido y fecha). Permite continuar otro día y explicar después por qué cambió un precio.
- **Cierre:** el interruptor pasa a `INVENTORY` solo con cero diferencias pendientes y cero productos activos sin pasar. El servidor lo comprueba otra vez dentro de la transacción, porque la tienda antigua se puede editar mientras tanto.

### 6.4 «Mi negocio»

`business_profiles`, con una fila por cuenta: `ownerId`, nombre, logo, NIT, teléfono, WhatsApp, dirección, horario, Instagram, Facebook, TikTok, versión y `storeSource`.

1. **Relleno:** se copian los datos del catálogo principal. Con un solo catálogo sin archivar, ese es el principal. Con varios, se propone el activo con más pedidos y el dueño lo confirma. Un campo vacío **no** se completa solo con el de otro catálogo: se ofrece.
2. **Convivencia:** mientras exista el frontend antiguo, `PUT /catalogs/:id` del catálogo principal escribe también en el perfil, y guardar el perfil escribe también en el catálogo principal, en la misma transacción. Así las dos versiones leen lo mismo.
3. **Lectura:** la tienda y las cotizaciones nuevas leen el perfil. Las cotizaciones emitidas conservan `quotationSellerSnapshot`. Los recibos (F5b) nacerán leyendo el perfil.
4. **Logo:** hoy el PDF solo acepta rutas `<catalogId>/branding/`. La ruta nueva, `<userId>/business/`, obliga a cambiar esa validación, la limpieza del cierre de cuenta y el informe de archivos huérfanos. El PDF omite los logos WebP: la pantalla debe decirlo.
5. **Numeración:** `quotationCounter` sigue por catálogo en este bloque. Dos catálogos ya pueden tener el mismo número emitido, así que unirla exige decidir desde cuál continuar (pregunta 7).

### 6.5 BigInt sin romper la tienda

**`products.price` y `salePrice` se quedan en INT.** Con `INVENTORY`, la tienda lee `item_commercial_terms`, que ya es BIGINT. Convertir `products` obligaría a tocar el editor, el importador, las acciones masivas y sus pruebas, para retirarlos después.

**Sí se amplían** `orders.total`, `order_items.unitPrice` y `order_items.subtotal`. Medido una vez en local, con 50.000 pedidos y 100.000 líneas:

| Conversión | Tiempo con la tabla bloqueada |
|---|---:|
| `orders.total` | 2,9 s |
| `order_items.unitPrice` y `subtotal`, en una sola orden | 4,8 s |

PostgreSQL reescribe la tabla y bloquea lecturas y escrituras durante ese tiempo. Va en **su propia migración**, en una hora tranquila y con `lock_timeout`, para que desista en lugar de formar una cola.

**API publicada con las columnas ya ampliadas [Reproducido]:** el cliente Prisma actual, que declara `Int`, lee y escribe bien sobre BIGINT, e incluso leyó 3.000.000.000. La migración puede aplicarse **antes** que el código.

Orden:

1. Migración de columnas. Nada cambia para la API ni el frontend publicados.
2. API con `BigInt` en el esquema Prisma. `JSON.stringify` falla con `BigInt`, así que cada respuesta de pedidos se convierte de forma explícita. Las rutas actuales siguen enviando **números**.
3. Las rutas nuevas de la tienda envían el dinero como **cadena decimal**, igual que las de inventario y ventas.
4. Un tope de $1.000.000.000.000 por precio en la tienda mantiene exactos los números JSON mientras convivan: 50 líneas × 99 unidades × 10¹² = 4,95 × 10¹⁵, menor que 2⁵³. Es el mismo tope que ya tienen los servicios. Un precio mayor se marca en el panel como «no se puede mostrar»; no desaparece en silencio.

### 6.6 Reseñas, banners, destacados y direcciones

- **Reseñas:** `product_reviews` añade la referencia. Al unir tres productos en una referencia se juntan sus reseñas, sin borrar ninguna. El promedio puede cambiar (pregunta 6).
- **Banners:** se traducen los destinos a la referencia o categoría nueva. Uno sin destino válido se conserva desactivado y aparece en la revisión.
- **Destacados:** si cualquiera de los productos unidos era destacado, la referencia lo es. Si se supera el límite de 5, el dueño elige.
- **Direcciones:** el slug nuevo sale del nombre de la referencia, único por catálogo. Los actuales `…/producto/<slug>` redirigen (308) a la referencia con su variante, por la cadena `products.slug → inventoryItemId → referencia`. El canonical no lleva la variante. Cambiar el nombre **no** cambia el slug.
- **Carritos abiertos:** el carrito actual (v2) guarda ids de producto. El nuevo (v3) guarda variantes y traduce los antiguos con la misma cadena. Lo que no se pueda traducir se avisa; no se borra en silencio.

## 7. Pedidos y cotizaciones: qué copian

| Dato | Hoy | Debe copiar |
|---|---|---|
| Producto del catálogo | `productId` (nulo si se borra) | Se conserva para los pedidos antiguos |
| Variante | **No se guarda** | `inventoryItemId`, solo para convertir. No se usa para mostrar |
| Nombre | `productName`, del producto | Nombre visible: referencia y atributos, p. ej. «Forro iPhone 13 Pro · Mármol negro» |
| SKU, atributos, condición y tipo | No | Copia en la línea. «Usado» o «Reacondicionado» es parte de lo ofrecido |
| Precio unitario | `unitPrice`, ya con la oferta | Igual, en BIGINT |
| Precio normal | No | `regularUnitPrice`, nulo sin oferta. Permite el tachado en la cotización y explica la diferencia al convertir |
| Fin de la oferta | No | `offerEndsAt` |
| Subtotal y total | INT | BIGINT |
| Existencias | No | **No copiarlas.** El pedido es una solicitud y no reserva |
| IMEI | No | **Nunca en el pedido.** Queda en la venta, al convertir |
| Vendedor | Copia del catálogo al emitir la cotización | Igual, desde «Mi negocio» |

Reglas para el contrato:

- **Pedido.** `createPublicOrder` acepta líneas `{ variantId, quantity }` y sigue aceptando `{ productId, quantity }` del frontend antiguo. Con `INVENTORY`, traduce el producto a su variante. Las dos formas no se mezclan en un pedido. No se repite una variante; sí puede haber varias de la misma referencia.
- **Token de cotización.** Uno nuevo, `q2.`, calculado con la variante, la cantidad, el precio y la oferta, **sin stock**. Los importes se serializan como cadena. El servidor acepta `q1.` mientras haya páginas antiguas abiertas.
- **Bloqueos.** Cotizar pasa a ser una lectura sin bloqueos. El alta del pedido mantiene el del catálogo (idempotencia y borrado) y lee precio y oferta en una sola consulta. No mueve dinero ni existencias, así que no necesita bloquear artículos.
- **Conversión.** Usa `order_items.inventoryItemId`; si es nulo (pedido antiguo), usa el enlace actual. `SaleLine` es única por venta y artículo: si dos líneas antiguas apuntan a la misma variante, se suman cuando tienen el mismo precio y se rechazan con un mensaje claro cuando no.
- **Pedidos de productos que solo estaban en el catálogo.** Hoy no se pueden convertir (`ORDER_ITEM_NOT_INVENTORY`). Cuando el asistente vincula el producto, pasan a poder convertirse sin tocar el pedido.
- **Cotización en PDF.** Muestra la variante, la condición si no es nueva y el precio normal tachado. La validez de 15 días **puede superar el fin de la oferta** (pregunta 8).
- **Privacidad.** Las columnas nuevas no contienen datos personales. Anonimizar y borrar un pedido no cambian.

## 8. La tienda pública leyendo del inventario

### 8.1 Consultas propuestas

| Ruta nueva, aditiva | Devuelve |
|---|---|
| `GET /public/stores/:publicId` | Negocio, diseño, categorías visibles con cantidad, banners y destacados |
| `GET /public/stores/:publicId/products?category&q&sort&cursor` | 24 referencias: slug, nombre, marca, precio mínimo y máximo, «en oferta», disponibilidad, número de variantes y una foto |
| `GET /public/stores/:publicId/products/:slug` | Referencia con sus variantes: id, atributos, condición, precio, precio normal, fin de la oferta, disponibilidad y fotos |
| `POST /public/stores/:publicId/quote` | Líneas por variante, sin stock |

- **Paginación.** Por cursor (`listedAt`, `id`) en el orden por defecto, sin contar el total. Se piden 25 filas para saber si hay otra página. El orden por precio calcula todas las referencias y usa desplazamiento.
- **Primero la página, después los agregados.** La consulta elige 25 referencias y solo entonces calcula precio, oferta, existencias y foto. Así el costo de los agregados no crece con el inventario.
- **Disponibilidad de la referencia.** «Agotado» si todas sus variantes están en 0, «Disponible» si alguna supera el umbral y «Últimas unidades» en los demás casos. Cada variante muestra además la suya.
- **Búsqueda.** Reutiliza `searchKey`. Esa clave incluye el SKU y el código de barras, así que un visitante podría adivinarlos buscando. Se recomienda una clave pública sin esas partes.
- **Imágenes.** Una sola llamada de firma por página, con `createProductImageSignedUrls`, que ya existe. Guardar la firma en memoria unos 50 minutos (vale 60) mantiene la misma URL y deja que el navegador reutilice la foto. Hoy cada visita recibe URL distintas.

### 8.2 Tiempos medidos

PostgreSQL 17 local, Node 24, Windows, caché caliente y los datos de la sección 3.1. Son tiempos desde Node con Prisma, sin red. En producción serán mayores: hay que sumar la red entre Render y la base, y los límites del plan.

**Tienda actual** (6.200 productos activos, 15 repeticiones):

| Medida | p50 | p95 |
|---|---:|---:|
| Consulta completa | 1.339 ms | 1.429 ms |
| Consulta y JSON, con firmas simuladas sin espera | **1.415 ms** | 1.478 ms |
| 10 visitas a la vez, hasta terminar todas (una medida) | 3.402 ms | — |
| Cotizar 50 líneas (30 repeticiones) | 18 ms | 26 ms |

La respuesta pesa **7,96 MB** (0,82 MB con gzip) y exige **6.400 firmas**. Con Supabase real, esas 6.400 llamadas se suman al tiempo medido, y la página se rinde a los 8 segundos.

**Tienda propuesta** (2.000 referencias y 6.000 variantes, 40 repeticiones; solo consultas, sin controlador ni firmas):

| Medida | p50 | p95 | Filas |
|---|---:|---:|---:|
| **Portada: primera página y categorías con cantidad** | **31 ms** | **34 ms** | 25 + 19 |
| — primera página sola | 31 ms | 36 ms | 25 |
| — categorías con cantidad solas | 28 ms | 31 ms | 19 |
| Página filtrada por categoría | 4 ms | 8 ms | 25 |
| Orden por precio, página 49 | 66 ms | 70 ms | 25 |
| Búsqueda con resultados | 19 ms | 21 ms | 14 |
| Búsqueda sin resultados | 18 ms | 19 ms | 0 |
| Ficha con sus variantes | 0,5 ms | 1,7 ms | 3 |
| Cotizar 50 variantes, sin bloqueos | 1,4 ms | 2,8 ms | 47 (3 no visibles) |
| 10 portadas a la vez, hasta terminar todas (una medida) | 262 ms | — | — |

La portada pesa unos 9 KB, más las 24 URL firmadas.

Cómo leer estas cifras:

- **El listado se ejecuta en 1,4 ms con `EXPLAIN ANALYZE`**, pero tarda 31 ms desde Prisma. Lo más probable es que PostgreSQL pase a un plan genérico tras varias ejecuciones de la consulta preparada; no se confirmó. En C-7 hay que mirarlo antes de añadir índices: la portada podría bajar bastante.
- **Índice usado en el prototipo:** `catalog_listings (catalogId, listedAt DESC, id) WHERE NOT hidden`. El resto son índices que ya existen o las claves de las tablas nuevas. Con este tamaño, la búsqueda no necesita `pg_trgm`.
- El prototipo se creó en un esquema desechable. No está en el repositorio.

### 8.3 Caché

**Recomendación: empezar sin caché de datos.** Con 31 ms no hace falta, y se conserva la regla actual: archivar retira la tienda al instante. Si el tráfico lo exige más adelante:

- solo la portada y los listados, entre 30 y 60 segundos, con una clave que incluya el catálogo y todos los filtros;
- **nunca** la cotización ni el pedido;
- una oferta que empieza o termina dentro de ese plazo lo acorta;
- el dueño acepta que archivar u ocultar tarde hasta ese plazo, y se actualiza [decisiones.md](decisiones.md).

El límite por IP (4.14) se resuelve aparte, y la tienda nueva lo hace más urgente porque pide páginas en lugar de una sola respuesta. Las lecturas del servidor de Next necesitan un cupo propio, autenticado con un secreto entre Vercel y Render. Requiere una variable nueva en ambos servicios, que configura el dueño.

### 8.4 Lo que nunca debe salir

| Dato | Riesgo concreto | Defensa |
|---|---|---|
| Costos (`referenceUnitCost`, costo de la unidad) | El costo está en la misma tabla que el precio | `SELECT` con columnas explícitas; nunca `include: { commercialTerms: true }` |
| IMEI y seriales | Las variantes `UNIT` tienen unidades | Las consultas públicas no tocan `inventory_units` |
| Stock exacto, `minimumStock`, averiados y en proveedor | Se calculan en la misma consulta que la disponibilidad | La comparación se hace en SQL: el número no llega a Node. Ningún error ni token depende de él |
| Datos de otras cuentas | Uniones por id sin dueño | Toda unión repite `ownerId`, con claves foráneas compuestas `(id, ownerId)` |
| SKU, código de barras y proveedor | El slug que genera hoy la publicación lleva el SKU | Slug por nombre y búsqueda pública sin SKU |
| Rutas de Storage | Contienen el id de la cuenta o del catálogo. La API reenvía hoy `imagePath` de los banners | Solo la URL firmada. La ruta sigue visible dentro de ella: evitarlo exige nombres opacos |
| Versiones, ids de la cuenta y motivos | Permiten seguir la actividad del negocio | Esquema Zod estricto de **salida** |
| Ocultos, archivados, servicios y cuentas cerradas | Accesibles por URL directa, cotización u Open Graph | Una sola condición de visibilidad, usada por listado, ficha, cotización, pedido, reseñas y Open Graph |

Prueba obligatoria: una lista permitida de claves para cada respuesta pública, con datos centinela (un costo, un IMEI y un stock reconocibles) que no deben aparecer en el JSON ni en el HTML.

## 9. Riesgos

| Riesgo | Gravedad | Cómo se reduce |
|---|---|---|
| Publicar de golpe inventario que el dueño no quería mostrar | Alta | Lo existente sin publicar nace oculto; vista previa con la cantidad exacta antes de cambiar |
| Duplicar productos al pasar el catálogo al inventario | Alta | Vincular antes que crear, recibo por producto y comparación por SKU |
| Precio distinto en la tienda y en Vender durante el cambio | Alta | Interruptor por cuenta; ofertas solo con `INVENTORY`; una sola función de precio |
| Cargar existencias que no son reales | Alta | Nacen en 0; cargarlas es una opción aparte, con motivo y bloqueo de la cuenta |
| Costos, stock o IMEI en una respuesta pública | Alta | Sección 8.4 y su prueba, antes de abrir las rutas nuevas |
| Una pestaña antigua confirma una venta sin la oferta | Media | `PRICE_CHANGED` por precio vigente; la API rechaza y Vender recarga |
| Las migraciones del bloque se suman a otras pendientes | Media | Cada runbook lista las anteriores y trae su consulta previa. El dueño confirma cuáles están aplicadas |
| Enlaces compartidos por WhatsApp que dejan de abrir | Media | Redirecciones desde `products`, con pruebas, y `products` sin borrar |
| Archivos que sobreviven al cierre de la cuenta | Media | Corregir 4.13 antes de copiar fotos |
| Siete plantillas de tienda que adaptar a variantes | Media | El selector, el precio y la disponibilidad son componentes comunes; las plantillas solo los colocan |
| Bloqueo de `orders` al ampliar columnas | Baja | Migración propia, `lock_timeout` y hora tranquila |

Las tablas nuevas deben respetar el cierre de cuenta: rechazar las escrituras de una cuenta cerrada (como `guard_closed_catalog_write`) sin tomar `users` antes que el pedido o el catálogo.

## 10. Fases propuestas (sustituidas por el contrato)

> Numeración **antigua**. La vigente es la de la [sección 9 del contrato](catalog-contract.md).

Un push a `main` despliega la API y el frontend a la vez, sin orden garantizado. Por eso cada fase funciona con la API nueva y el frontend viejo, y al revés. El dueño aplica cada migración **antes** del push de su fase, con su runbook y su consulta previa.

| Fase | Contenido | Migración aparte | Convivencia |
|---|---|---|---|
| **C-1. Correcciones de la tienda actual** (publicada, `74dfc4d`) | Fallos 4.1, 4.4, 4.9, 4.10 y 4.13. Firmas por lotes. La API añade `availability`; el frontend la usa y deja de exigir `stock`. El panel de publicación roto (4.2 y 4.3) se **oculta**, no se repara | No hizo falta | La API mantiene `stock` en esta fase, porque el carrito viejo lo exige. El frontend nuevo acepta respuestas sin `availability` |
| **C-2. Mi negocio y catálogo principal** | Pantalla en Ajustes, relleno y escritura doble. Cotizaciones y tienda leen el perfil. La API deja de enviar el stock exacto | `business_profiles` y `catalogs.isPrimary` | El frontend viejo (C-1) edita el catálogo, que actualiza el perfil, y ya no necesita `stock` |
| **C-3. Pedidos preparados** | Pedidos en BigInt; copia de la variante, sus atributos y el precio normal; conversión por `inventoryItemId` | Dos: ampliar a BIGINT, sola; y las columnas nuevas de `order_items` | Las columnas nuevas admiten nulos. Las rutas siguen enviando números |
| **C-4. Base de la tienda por referencia** | Publicaciones, presentación de categorías, trigger y relleno. Nadie las lee todavía | `catalog_listings`, `catalog_category_settings`, referencia en las reseñas y correspondencia de categorías | Sin cambios visibles |
| **C-5. Precio vigente en Vender** | Función única de precio, `PRICE_CHANGED` por precio vigente, precio tachado en Vender y ofertas en la exportación. Crear ofertas sigue cerrado | Oferta en `item_commercial_terms`; `regularUnitPrice` y `checkedUnitPrice` en `SaleLine` | Sin ofertas, el precio vigente es el normal: nada cambia |
| **C-6. Asistente** | Vincular o crear, lista de diferencias, revisión de categorías y copia de fotos. No cambia el origen de la tienda | `catalog_migration_choices` y sus recibos | La tienda vieja sigue igual, salvo los productos vinculados, que heredan el precio y el stock del inventario. El asistente lo avisa antes |
| **C-7. Tienda nueva y cambio de origen** | Rutas `/public/stores`, selector de variantes, carrito v3, pedido por variante, redirecciones, SEO y panel nuevo de Catálogo. El interruptor activa la tienda nueva **y** las ofertas de la cuenta | No | La ruta antigua sigue respondiendo a las páginas abiertas. Una cuenta `LEGACY` no nota nada |
| **C-8. Retiro** | Quitar el editor, el importador y las acciones masivas del catálogo, y las sobrescrituras. Solo con **todas** las cuentas en `INVENTORY` | Al final: borrar lo que ya no tenga lectores. `products` se conserva por los pedidos y las redirecciones | Es la única fase con el orden inverso: primero el código que deja de leer, **después** la migración |

- **C-1 no depende de ninguna respuesta del dueño.** Corrige la caída de la tienda y prepara el fin del stock público.
- **El enlace en C-6 tiene un efecto inmediato.** Al vincular un producto, la tienda vieja pasa a mostrar el precio y el stock del inventario. Para evitar cambios a medias, el contrato puede guardar el vínculo como pendiente y aplicarlo con el cambio de origen. Es lo que se recomienda.
- **C-7 es la más grande.** Si hace falta partirla: C-7a, rutas y pruebas de fuga de datos; C-7b, tienda; C-7c, panel e interruptor.
- **C-3 y C-5 tocan ventas.** Deben pasar `test:sales-postgres`, `test:account-lock-postgres`, `test:price-cut-postgres`, `test:services-postgres` y `test:inventory-units-postgres`.

## 11. Pantallas que necesitan maqueta

Con maqueta, antes de su fase:

1. **Mi negocio** (C-2): formulario, logo y vista previa en la tienda y en la cotización. También la entrada «Ajustes», que hoy abre la cuenta.
2. **Precio con oferta en Vender** (C-5): precio normal tachado y aviso cuando el precio cambió.
3. **Asistente, paso 1** (C-6): lista con «Vincular», «Crear» y «Revisar», selección múltiple, progreso y resultado.
4. **Asistente, paso 2** (C-6): diferencias entre la tienda y el inventario, campo a campo, en escritorio y en móvil. Es la más delicada.
5. **Inicio de Catálogo** (C-7): catálogo principal, enlace para compartir, pedidos y por qué no se ve un producto («sin foto», «sin precio», «oculto»). Los catálogos secundarios, en segundo plano.
6. **Productos en la tienda** (C-7): interruptor de ocultar, destacados y enlace a la ficha de Inventario. Sustituye al editor.
7. **Categorías en la tienda** (C-7): ordenar y ocultar, también con teclado.
8. **Ficha pública con selector de variantes** (C-7): precio, oferta, disponibilidad y agotado que se puede pedir. Con 1 variante y con 30, primero en móvil.
9. **Tarjeta pública de referencia** (C-7): «Desde $X», oferta y «Últimas unidades».
10. **Oferta en la ficha de Inventario y oferta masiva** (C-7).

Sin maqueta nueva: pedidos, reseñas, banners, plantillas, paletas y distribución. Conservan su pantalla, con los textos ajustados. El carrito solo añade la variante y cambia el texto de disponibilidad.

## 12. Preguntas para el dueño

> Respondidas en el [contrato](catalog-contract.md), secciones 3 y 12.

1. **¿Alguna cuenta usa varios catálogos como negocios distintos**, con otro nombre o NIT? «Mi negocio» permite uno por cuenta. *Propuesta:* uno por cuenta; dos negocios reales usan dos cuentas.
2. **¿El inventario que ya existe y no está en la tienda empieza oculto?** *Propuesta:* sí, con un botón para mostrar todos los que tengan precio y foto.
3. **¿Qué hacemos con «modelo» y «especificaciones»?** *Propuesta:* añadirlos al final de la descripción al pasar el producto, con vista previa. La alternativa es un campo nuevo en la referencia.
4. **¿La tienda conserva las imágenes de las categorías?** *Propuesta:* sí, como presentación de cada catálogo, junto al orden y la visibilidad.
5. **¿Desde cuántas unidades se dice «Últimas unidades» si el mínimo es 0?** *Propuesta:* 2 o menos.
6. **Al unir varios productos en una referencia, ¿se juntan sus reseñas?** *Propuesta:* sí.
7. **¿La numeración de cotizaciones sigue por catálogo?** *Propuesta:* sí, en este bloque.
8. **Si una oferta termina antes de los 15 días de la cotización, ¿se respeta el precio ofrecido?** *Propuesta:* sí; si el precio ya cambió, el dueño lo confirma al convertir.
9. **¿Se puede hacer una rebaja con motivo (V-1) sobre un precio en oferta?** *Propuesta:* sí, con su motivo, como hoy.
10. **¿Qué más va en «Mi negocio»?** *Propuesta:* también el correo, la ubicación y las condiciones de cotización. La descripción y el mensaje de WhatsApp se quedan en cada catálogo.
11. **¿Se retiran el importador de Excel y la carga por fotos del catálogo?** *Propuesta:* el de Excel sí, porque Inventario ya tiene el suyo. La carga por fotos conviene llevarla a Inventario antes de retirarla.

Además, hace falta el resultado de la [consulta previa](#33-consulta-previa-para-el-dueño) antes de escribir el contrato de C-4 y C-6.
