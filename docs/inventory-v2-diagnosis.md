# Inventario v2 — diagnóstico I-0

> Las decisiones finales están en `docs/inventory-v2-contract.md`; donde difieran, manda el contrato (hoja, ofertas, sobrescrituras).

Fecha: 30/11/2026. Rama `i-0`, sobre `main` en `d1c8a3b`. Contrasta el [borrador del contrato](inventario-v2-contrato.md) con el código real y propone cómo migrar sin romper nada. **Solo documentación:** no cambia código, esquema ni datos, y no consulta producción.

**Decisiones del dueño del 30/11/2026 que este diagnóstico ya asume** (todavía no están escritas en el borrador):
- garantía por defecto de 180 días (nuevo), 30 (usado o reacondicionado) y 0 (accesorios), editable por producto;
- las categorías son del inventario y cada catálogo puede ocultarlas y ordenarlas libremente;
- se retiran las sobrescrituras de nombre, descripción y precio de la publicación. La sección 4.3 propone qué hacer con las que existen hoy.

Cómo se hizo: lectura de `schema.prisma`, las migraciones, los repositorios, servicios y rutas de inventario, lotes (INV1), hoja, compatibilidades, publicación, catálogo público, ventas y pedidos, el frontend, las pruebas y `docs/inventory*.md`. La búsqueda se midió en un PostgreSQL 17 local desechable, con datos sintéticos y sin extensiones (sección 6). Las dos pruebas que fallaban se reprodujeron en local (sección 7).

## 1. Resumen

1. **El borrador encaja con el modelo actual en lo principal.** «La variante es el `InventoryItem` de hoy» mantiene intactos Ventas, Cartera, lotes, movimientos y publicaciones. I-1 puede ser aditivo.
2. **Siete puntos del borrador chocan con el código o con reglas vigentes** y hay que decidirlos antes de I-1 (sección 3). Los que más afectan al diseño:
   - el libro de movimientos solo sabe de existencias disponibles;
   - una unidad con IMEI tiene que elegirse al confirmar, no al entregar;
   - el precio editable de un servicio choca con «los precios se calculan en el servidor».
3. **Las compatibilidades no se pueden «mover»:** la base de datos congela `kind` e `inventoryItemId` de cada conjunto. Propuesta: no moverlas en I-1. Con referencias 1:1 no hace falta, y al agrupar variantes se crea un conjunto nuevo de la referencia que copia y registra las anteriores (sección 4.2).
4. **La búsqueda cabe holgadamente en 300 ms sin extensiones:** 1–8 ms con 10.000 variantes por cuenta. Lo que falta es lo que encuentra, no la velocidad. Propuesta: una clave de búsqueda precalculada y normalizada, sin índice nuevo por ahora; `pg_trgm` solo si una cuenta supera unas 100.000 variantes (sección 6).
5. **Lo que falla hoy:**
   - `test:inventory-postgres` falla por una causa ajena al inventario: usa el cliente de Prisma actual sobre una cadena de migraciones parcial (P2022).
   - `verify-inventory-browser` **hoy pasa** (11/11). Sus fallos antiguos ya no se reproducen (sección 7).

## 2. Mapa de consumidores

Quién lee (L) o escribe (E) cada campo que el borrador toca. «Pruebas» incluye los ensayos PostgreSQL y de navegador. «Público» es la tienda (`/c/...`) y sus pedidos.

| Campo o tabla | API | Frontend privado | Público | Pruebas |
|---|---|---|---|---|
| `InventoryItem.name` | E: `inventory.repository` (alta y edición), lotes INV1 (`inventory-batch-plan/service`), aplicación de la hoja (`inventory-workbook-preview` → lote `GRID`). L: exportación, ventas (copia en `SaleLine.itemName`), publicación (copia inicial en `Product.name`) | Inventario (`page.tsx`, `InventoryDetails`, `InventorySheet`, `WorkbookReading`), Vender (`ProductGrid`, `pos-ui`) | Indirecto: la tienda muestra `Product.name`, copiado al publicar (sección 3.8) | `verify-inventory*`, `verify-sell-browser`, lotes |
| `InventoryItem.sku` | E: alta y edición, INV1, hoja. L: búsqueda, ventas (copia), publicación (slug `sku-id`), exportación | Inventario, Vender, hoja | Solo en el slug del producto publicado | Ídem |
| `stock`, `stockVersion` | E: movimientos manuales, INV1, ventas (confirmar, cancelar y devolver revendible), conversión de pedidos. L: Inicio (stock bajo), cierre de cuenta, cotización del carrito | Inventario, Vender (disponibles y agotado) | L: `catalog.repository` (stock del artículo si está enlazado; si no, `Product.stock`), `cart-quote` | `verify-inventory-postgres`, `sale-integrity`, `account-lock`, lotes |
| `minimumStock`, `dataVersion` | E: alta y edición, INV1. L: Inicio (stock bajo), exportación. `dataVersion` lo sube el trigger `inventory_versions` solo si cambian `name`, `sku` o `minimumStock` | Inventario, Vender (aviso de stock bajo) | — | Lotes, inventario |
| `ItemCommercialTerms` (`unitSalePrice`, `referenceUnitCost`, `version`) | E: `PUT /items/:id/commercial-terms`, INV1. L: ventas (precio, costo y versión copiados; `PRICE_CHANGED`), conversión, publicación, precio público, carrito, exportación | Inventario, Vender, hoja | L: `public-product-price` (precio del artículo si no hay `priceOverride`), `cart-quote` | 15 archivos de pruebas de la API |
| `InventoryMovement` (`type`, `origin`, `saleMovementRole`, `delta`) | E: `applyInventoryMovement`, INV1, ventas. Las CHECK atan cada fila al saldo disponible (`IN`/`OUT`/`ADJUSTMENT`) | Historial de movimientos | — | Inventario, ventas, lotes |
| `InventoryItemImage` | E/L: `inventory-publication.service` (subir, principal, borrar si no está publicada) | `InventoryPublicationPanel` | L: `catalog.repository` (la principal sustituye a las fotos del producto) | `inventory-publication-image.test`, `catalog-highlights.test` |
| `InventoryPublication` (`titleOverride`, `descriptionOverride`) | E: `publish` y `update` copian la sobrescritura o el nombre del artículo en `Product.name/description` | `InventoryPublicationPanel` | Indirecto, a través de `Product` | `inventory-publication.test` |
| `InventoryPublication.priceOverride` | E: publicación. L: `public-product-price`, `cart-quote`, `catalog.repository` | `InventoryPublicationPanel` | **Sí:** decide el precio de la tienda y del pedido | 6 archivos de pruebas |
| `Product.categoryId`, `Category` | E: catálogo (`product.service`, `product-bulk`, `product-import`, `category.service`). L: tienda, destacados | `CatalogCategories`, `CatalogProductEditor`, acciones masivas | **Sí:** filtro de categorías de la tienda (`PublicCategoryFilter`, `public-category`) | 15 API + 16 navegador |
| `Product.price/salePrice/saleStartsAt/saleEndsAt/stock` | E: editor de producto del catálogo, importación, acciones masivas, publicación (copia el precio y el stock). L: precio público con ofertas (`product-pricing`) | Catálogo | **Sí** | `product-pricing`, `public-product-price`, `cart-quote` |
| `Product.inventoryItemId` | E: publicación. L: tienda, carrito y pedidos (bloquean el artículo `FOR UPDATE`), conversión de pedidos | — | Sí (elige la fuente de precio y stock) | Varios |
| `CompatibilitySet` e `ItemCompatibility` | E/L: `compatibility.repository/service` por artículo (`/inventory/items/:id/compatibilities`) | `InventoryCompatibilities` | — | `compatibility.test`, `verify-compatibilities-browser` |
| `SaleLine` (`itemName`, `sku`, `unitPrice`, `unitCost`, `commercialTermsVersion`) | E: borrador, confirmación y conversión. L: detalle, historial del cliente, Inicio, cierre y pedidos (comprobante) | Vender, Historial, `OrdersPanel` | — | Ventas, cartera, Inicio |
| `SaleReturnLine.damagedQuantity` | E: devoluciones (sin movimiento: `SALE_RETURN_DAMAGED` existe pero «nunca se escribe»). L: valor devuelto (Inicio, pagos) | Historial | — | Ventas y pagos |
| `InventoryWorkbook` | E/L: `GET/PUT /inventory/workbook`; vista previa y aplicación (crea un lote INV1 `GRID`) | `/dashboard/inventario/hoja` (`FreeWorkbook`, `WorkbookReading`, lector XLSX) | — | `inventory-workbook*.test`, `verify-inventory-workbook-http-postgres`, `verify-free-workbook-restore`, `verify-workbook-reading` |

**Consecuencia:** el nombre, el precio, la categoría, la foto y el stock que ve la tienda **no salen hoy de una sola fuente**:
- el nombre y la descripción son copias tomadas al publicar;
- el precio sale del artículo, salvo que haya sobrescritura, y encima se aplican las ofertas del catálogo;
- la categoría sale del catálogo;
- la foto sale del artículo si tiene principal, y si no del producto.

Eso es lo que cambia la fase de Catálogo (R6 + F1f).

## 3. Contradicciones y propuestas

| # | Dónde choca | Hoy | Propuesta |
|---|---|---|---|
| 3.1 | **Averiados y en proveedor «derivados del libro»** (§3.6, §4) | El libro solo registra el saldo **disponible**: cada fila tiene `previousStock`/`resultingStock` y la CHECK `inventory_movements_balance_check` exige que cuadren con `IN`, `OUT` o `ADJUSTMENT`. Un paso de averiado a en proveedor no cambia lo disponible y no cabe. | Añadir al libro un **cubo** (`bucket`: `AVAILABLE`, `DAMAGED`, `AT_SUPPLIER`) y un tipo `TRANSFER` (de cubo a cubo), con saldos previo y resultante **del cubo afectado** en cada fila. El contador de cada cubo es la suma de su libro. Las filas de hoy son `AVAILABLE`, sin reescribir. Es una migración de I-4 que sustituye CHECK, no aditiva pura: ensayarla con el libro real copiado. |
| 3.2 | **Unidad con IMEI elegida «al convertir o al entregar»** (§8) | El stock se descuenta **al confirmar** y la conversión crea una venta **confirmada** (F2a-3c). Si el stock de una variante `UNIT` son sus unidades `AVAILABLE`, la unidad tiene que salir al confirmar. | La unidad se elige **al confirmar** (Vender y conversión). Una conversión de un pedido con variantes `UNIT` exige elegir las unidades en el diálogo, o crea un **borrador**. «Al entregar» solo sería posible reservando sin descontar, lo que cambia la regla vigente. |
| 3.3 | **Servicio con «precio editable por línea»** (§3.5, §5.1) | Agents.md: «los precios se calculan en el servidor; no se confía en precios enviados por el cliente». `SaleLine` exige `commercialTermsVersion`, y la confirmación rechaza `PRICE_CHANGED`. | Admitir precio manual **solo** en líneas `SERVICE`, enviado por el dueño autenticado, entre 0 y 1e12, con `priceSource = MANUAL` en la línea y el precio de referencia copiado al lado. Requiere tu aprobación explícita como excepción a la regla. |
| 3.4 | **Servicio «sin stock ni movimientos»** | Confirmar bloquea artículos, exige `stock >= cantidad` y escribe `SALE_CONFIRMATION` con `quantity > 0`. `stock` es `NOT NULL`. | Las líneas `SERVICE` se saltan el bloqueo, la comprobación y el movimiento. El stock se queda en 0 y una CHECK impide moverlo. Pedidos y catálogo no pueden marcarlo agotado. |
| 3.5 | **Fin de garantía «copiado en la línea de venta»** (§5.1, §5.2) | La línea nace en el borrador, pero el fin de garantía solo se conoce **al entregar**. Las líneas confirmadas se tratan como copia inmutable. | Guardar los días de garantía en la línea al **confirmar** (copia) y el fin en una tabla aparte `sale_line_warranties`, escrita **al entregar**. Las líneas no se reescriben. |
| 3.6 | **«El catálogo deja de editar precio»** (§1, §5.3) | Las **ofertas** (`Product.salePrice`, `saleStartsAt`, `saleEndsAt`) se aplican en la tienda sobre el precio del inventario (`product-pricing`, `cart-quote`). | **Decisión pendiente:** las ofertas son precio. O pasan al inventario como precio de oferta por variante con fechas, o se quedan como promoción del catálogo (descuento temporal sobre el precio del inventario). Recomiendo lo segundo: es marketing de la tienda, no cambia el precio de Vender. |
| 3.7 | **«Un artículo vendible siempre pertenece a una referencia»** con API y frontend publicados a la vez | Entre la migración de I-1 y el push, la API antigua sigue creando artículos (alta, INV1 y hoja) sin referencia. | En I-1, un trigger `AFTER INSERT` en `inventory_items` crea la referencia 1:1 si falta. Así la API antigua no rompe la invariante. Cuando I-2 cree referencias explícitamente, el trigger solo cubre a los rezagados. |
| 3.8 | **Fuente única para nombre y descripción** | La tienda muestra `Product.name/description`, copiados al publicar y actualizados solo al editar la publicación. Renombrar en inventario no llega a la tienda. | En la fase de Catálogo, la tienda lee el nombre de la referencia más los atributos y la descripción de la referencia. Hasta entonces, sin cambios (§5.3 ya lo dice). |
| 3.9 | **El nombre visible de la variante «se guarda calculado»** (§3.2) | `name` lo escriben el alta, INV1, la hoja y la edición, y es lo que se copia en ventas. | Mantener `InventoryItem.name` como nombre visible guardado. Mientras la referencia tenga una sola variante sin atributos, editar uno edita el otro. Con atributos, `name` = referencia + atributos, recalculado por la API. INV1 y la hoja ganan columnas de referencia y atributos en I-3; hasta entonces escriben `name` como hoy. Añadir los campos descriptivos nuevos al trigger `inventory_versions`, o `dataVersion` no detectará conflictos sobre ellos. |
| 3.10 | **Tablas nuevas con `ownerId` y FK `(id, ownerId)`** (§7) | `inventory_movements` no tiene columna de dueño (se deriva del artículo). `inventory_items` usa `userId`. | Las tablas nuevas (unidades, eventos de unidad, garantías, reclamos) llevan `ownerId`. Para enlazar un movimiento con su unidad sin cruzar cuentas: FK `(unitId, itemId)` → `inventory_units(id, itemId)`, con la unidad atada a `(itemId, ownerId)`. |
| 3.11 | **Categorías del dueño en I-1 y tienda en R6** | La tienda filtra por `Product.categoryId` del catálogo. | Entre I-1 y R6 hay dos categorías, la del inventario y la del producto. La tienda sigue con la del catálogo hasta R6. La interfaz debe decirlo («la tienda usará esta categoría cuando se active Catálogo v2»). |

Correcciones menores al §2 del borrador:
- lo dañado de una devolución **sí queda registrado** en `SaleReturnLine.damagedQuantity`; lo que falta es su movimiento;
- `InventoryItem` también enlaza con `Product.inventoryItemId`, no solo con publicaciones;
- `Product.price` y `priceOverride` son `INT` (hasta $2.147.483.647). Los precios más altos del inventario no se publican: `resolvePublicProductPrice` los descarta.

## 4. Migración

### 4.1 Referencias 1:1 (I-1)

1. Tabla `inventory_products(id, ownerId, name, kind, categoryId?, brand?, description?, warrantyDays?, status, version, …)`, `UNIQUE (id, ownerId)`.
2. `inventory_items` gana `productId` (nulo en el esquema, obligatorio por trigger) y, nulos o con valor por defecto: `condition` (por defecto `NEW`), `barcode` (único parcial por dueño), `warrantyDays` y hasta 3 pares de atributos.
3. Relleno en la misma transacción: `INSERT INTO inventory_products SELECT … FROM inventory_items` (nombre copiado, tipo `QUANTITY`) y `UPDATE inventory_items SET "productId" = …`. El trigger `inventory_versions` no sube `dataVersion` por `productId`, así que las pantallas abiertas no ven conflictos falsos.
4. Trigger de referencia 1:1 al insertar (contradicción 3.7). FK `(productId, userId)` → `inventory_products(id, ownerId)`.
5. Garantía por defecto (decisión del dueño): 180 días si `condition = NEW` y el tipo es `UNIT`; 30 si usado o reacondicionado; 0 para accesorios. Al rellenar, los artículos existentes son `QUANTITY` y quedan con 0 hasta que el dueño los clasifique.

### 4.2 Compatibilidades: no moverlas

**Por qué no se pueden mover:**
- `compatibility_sets` tiene la CHECK `compatibility_set_inventory_only` (`kind = 'INVENTORY_ITEM'`);
- el trigger `compatibility_sets_identity_guard` impide cambiar `id`, `ownerId`, `inventoryItemId`, `kind`, `createdById` y `createdAt`;
- los eventos y los recibos son inmutables y nombran `setId`.

«Mover» un conjunto exige relajar esas reglas, que protegen el historial. No conviene.

**Propuesta:**
1. **I-1 a I-2: nada que mover.** Con referencias 1:1, las compatibilidades de la referencia son las de su única variante. La API de la referencia lee la **unión** de los conjuntos de sus variantes, como prevé el borrador.
2. **Al agrupar variantes (I-3), con una migración en esa fase:**
   - la CHECK pasa a `kind IN ('INVENTORY_ITEM','INVENTORY_PRODUCT')`;
   - `inventoryItemId` deja de ser obligatorio y se añade `inventoryProductId`, con una CHECK de exactamente uno;
   - el trigger de identidad se amplía con la columna nueva.
3. **Agrupar** crea un conjunto `INVENTORY_PRODUCT` nuevo y **copia** las compatibilidades de las variantes en una operación idempotente. Cada copia deja un evento `COPIED_FROM` con el conjunto y la compatibilidad de origen. Cuando dos variantes difieren en un modelo, gana `VERIFIED` sobre `PENDING`, y `PENDING` sobre `REJECTED` y `WITHDRAWN`; los conflictos se listan para revisión. Los conjuntos de las variantes quedan con `retiredAt` (columna no protegida), legibles como historial. Nada se borra ni cambia de dueño.
4. Desagrupar no devuelve las compatibilidades: la variante separada empieza sin conjunto o con una copia explícita.

### 4.3 Sobrescrituras existentes (decisión: se retiran)

Antes de retirarlas, una consulta de solo lectura en producción (la ejecutas tú) cuenta las publicaciones cuyo `titleOverride`, `descriptionOverride` o `priceOverride` no es nulo o difiere del artículo.

| Sobrescritura | Qué hacer |
|---|---|
| `priceOverride` | Por defecto, **el precio del inventario**: es el que ya cobra Vender. La tienda cambiaría de precio, así que una pantalla única en la fase de Catálogo lista cada diferencia («Tienda $X, inventario $Y») y deja elegir. Elegir el de la tienda crea una versión nueva de `ItemCommercialTerms`. Después la columna deja de leerse y se retira en una migración posterior. |
| `descriptionOverride` | Si la referencia no tiene descripción, se copia a la referencia. Si la tiene y difiere, entra en la misma lista para elegir. |
| `titleOverride` | El nombre de la tienda pasa a ser el de la referencia más los atributos. Si difiere, la lista ofrece «usar el título de la tienda como nombre de la referencia», que también cambia el nombre en Vender. |

Mientras convivan, la API deja de aceptar sobrescrituras nuevas (`400`) y sigue leyendo las existentes, para no cambiar precios en silencio. El frontend nuevo ya no las envía.

### 4.4 Categorías (decisión: del inventario; el catálogo oculta y ordena)

1. Tabla `inventory_categories(id, ownerId, name, normalizedName, icon?, position)` con nombre único por dueño (normalizado sin tildes ni mayúsculas).
2. Tabla `catalog_category_settings(catalogId, categoryId, hidden, position)`, por catálogo y con FK por dueño.
3. **Relleno**: una categoría del dueño por cada nombre normalizado distinto de sus `Category` (**los duplicados entre catálogos se fusionan**). Cada catálogo conserva su orden (`position`) y su estado (`active = false` pasa a `hidden`).
4. **Productos con inventario:** si todas las publicaciones del artículo tienen la misma categoría (ya fusionada), el artículo la recibe. Si difieren, queda sin categoría y entra en una lista de revisión.
5. **Productos sin inventario** (`Product.inventoryItemId` nulo: los creados en el catálogo o por importación) no tienen dónde recibir la categoría. Se quedan en el catálogo hasta la fase de Catálogo, que deberá:
   - convertirlos en artículos de inventario con stock 0 (su `Product.stock` es informativo y no está en el libro). Un paso opcional y explícito registra un `ADJUSTMENT` con motivo «Existencias del catálogo»;
   - o dejarlos como productos solo de catálogo, en una lista para el dueño.
6. `Category.imageUrl` pasa a ser el icono de la categoría del dueño cuando no haya conflicto entre catálogos.

## 5. La hoja de inventario (`InventoryWorkbook`)

**Qué es hoy:**
- un documento de hoja de cálculo libre (Univer) por cuenta, con hasta 10 pestañas, guardado entero como JSON (hasta 2 MiB) con versión e idempotencia;
- no es fuente de datos del inventario;
- su única conexión es **«Leer y aplicar»**: con una cabecera y un rango marcados y las columnas asignadas (`id`, `sku`, `name`, `quantity`, `minimumStock`…), crea un lote INV1 de origen `GRID` y lo aplica con las reglas de los lotes;
- consumidores: `/dashboard/inventario/hoja`, `GET/PUT /inventory/workbook`, `/workbook/preview` y `/preview/apply`, más 5 pruebas;
- su uso real en producción no consta en el repo. Una consulta de solo lectura (`count(*)` y `max("updatedAt")` de `inventory_workbooks`) lo diría.

| Opción | Ventajas | Costes y riesgos |
|---|---|---|
| **A. Mantener tal cual** | Nada se rompe; quien la usa sigue igual. | Se aleja del modelo v2: sin referencias, atributos, código de barras ni IMEI. Cada fase obliga a decidir si la hoja los entiende. Mantiene Univer y RxJS en el paquete. |
| **B. Convertir en vista de importación y exportación** (recomendada) | Ya hace la mitad: «Leer y aplicar» termina en INV1. Basta con: abrir la exportación de INV1 en la hoja, ampliar el mapeo de columnas a referencia, atributos, código de barras y categoría (I-3), y presentarla como «editar en hoja y aplicar», con su vista previa. El inventario sigue siendo la única verdad. | El documento guardado deja de ser un almacén libre: hay que avisar de que lo que no se aplique no es inventario. Las variantes `UNIT` (IMEI) necesitan su propio perfil de importación (§8 del borrador). |
| **C. Retirar** | Menos código y dependencias; una sola vía de importación (INV1 con archivo). | Pierde la edición tipo Excel en pantalla, que el dueño pidió el 18/11. Hay que exportar los documentos guardados antes de retirarla y anunciarlo. |

## 6. Búsqueda

**Hoy:** `GET /inventory/items?q=` (Inventario y Vender) hace `name ILIKE '%q%' OR sku ILIKE '%q%'` por dueño. Orden por `createdAt DESC, id DESC`, páginas de 24 con `OFFSET`, más un `count(*)` aparte. No busca en compatibilidades, atributos ni códigos, no ignora tildes, y «13pro» no encuentra «13 Pro». Las compatibilidades tienen su propia búsqueda de modelos (`normalizedKey`, con espacios).

**Medición** (PostgreSQL 17.11 local desechable, Windows, caché caliente, sin extensiones):
- dos cuentas con **10.000 variantes cada una**;
- 118 modelos por cuenta, con nombre canónico y alias («iphone13pro», «a54»);
- 12.000 conjuntos y 36.000 compatibilidades;
- el 30 % de los forros y vidrios no nombra el modelo y solo se encuentra por compatibilidad.

Tiempos de ejecución (`EXPLAIN ANALYZE`) en la cuenta A:

| Consulta | Página de 24 | `count(*)` | Peor caso (sin resultados) |
|---|---:|---:|---:|
| A. Actual (`ILIKE` en nombre y SKU) | 1,3 ms | 8,7 ms | 8,2 ms (recorre las 10.000) |
| B. Actual + compatibilidades en vivo (`EXISTS` sobre conjuntos y nombres) | 2,5 ms | 17,2 ms | 20,7 ms |
| C. Clave compacta precalculada (`search_key LIKE '%13pro%'`), sin índice nuevo | 0,3 ms | 7,8 ms | 6,7 ms |
| D. Prefijos de palabra precalculados + GIN integrado (`text[]`) | 5,5 ms | 2,9 ms | — |
| Coincidencia exacta de SKU (índice único actual) | 0,04 ms | — | — |

Cuántas encuentra cada una (cuenta A):

| Búsqueda | A | C | D |
|---|---:|---:|---:|
| «13 pro» | 306 | 543 | 747 |
| «13pro» | **0** | 543 | 543 |
| «iphone13pro» | **0** | 271 | 271 |
| «marmol» (sin tilde) | **0** | 1.000 | 1.000 |
| «a54» | 68 | 187 | 187 |
| «armol» (dentro de palabra) | 0 | 1.000 | 0 |

**Plan de la consulta actual** («13 pro», página 1):

```text
Limit (actual time=1.233..1.236 rows=24)
  -> Incremental Sort  Sort Key: "createdAt" DESC, id DESC
     -> Index Scan Backward using "inventory_items_userId_createdAt_idx" (actual time=0.041..1.213 rows=25)
          Index Cond: ("userId" = 'owner-a')
          Filter: ((name ~~* '%13 pro%') OR (sku ~~* '%13 pro%'))   Rows Removed by Filter: 790
Execution Time: 1.256 ms
```

**Conclusiones:**
- Con 10.000 variantes, **todas las opciones quedan por debajo de 25 ms**, lejos de los 300 ms. El índice `(userId, createdAt)` ya acota por cuenta y el resto es un filtro sobre pocos miles de filas.
- D (GIN integrado) encuentra de más (cada palabra por separado), no busca dentro de palabras y ocupa 26 MB para 20.000 variantes (148 claves por variante). Calcularla en SQL costó unos 3 ms por fila (60 s para 20.000). **No la recomiendo.**
- C se calcula barato (160 ms para 20.000 nombres) y encuentra todo lo pedido: sin tildes, con espacios y guiones opcionales, y por modelo compatible y sus alias.

**Propuesta:**
1. Columna `searchKey` en `inventory_items` (I-1, nula, rellenada en la migración con una función SQL de normalización). Contiene la versión compacta de: nombre de la referencia, atributos, marca, SKU, código de barras y los nombres y alias de los modelos compatibles no retirados ni rechazados. Después irán IMEI y serial de las unidades disponibles (I-5).
2. La API la recalcula en la misma transacción de cada escritura que la afecta: nombre, atributos, compatibilidades y alias de modelos (este último cambia muchas variantes: en lote, por dueño). Una comprobación en las pruebas compara cada `searchKey` con su cálculo.
3. **Coincidencia exacta primero:** SKU por el índice único actual, y código de barras e IMEI por sus índices únicos nuevos, antes de la búsqueda general.
4. Paginación por cursor en vez de `OFFSET`, y total aproximado o «más de N», para que el `count(*)` no crezca con la cuenta.
5. **`pg_trgm`, solo como propuesta para más adelante:** un índice GIN de trigramas sobre `searchKey` haría la búsqueda independiente del tamaño de la cuenta. Con 10.000 variantes no hace falta. Proponerlo cuando una cuenta pase de unas 100.000 variantes o la página supere 100 ms. No se activó ninguna extensión en esta medición.

## 7. Lo que falla hoy

| Prueba | Estado | Causa | Arreglo propuesto (antes de I-1) |
|---|---|---|---|
| `test:inventory-postgres` | **Falla** en `BASELINE_MIGRATIONS` | Aplica solo las migraciones anteriores al inventario y después crea usuario, catálogo y producto **con el cliente de Prisma actual**. Ese cliente nombra columnas que añaden migraciones posteriores. Reproducido en local: `product.create` → `P2022`, columna `products.inventoryItemId` (de `20261120204832_new`). | Escribir esos datos previos con SQL explícito, como ya hacen los ensayos de pagos y de cartera, y aplicar las migraciones posteriores antes de usar el cliente. Es el mismo arreglo que se hizo con `test:sales-postgres`. Sin cambios de esquema. |
| `verify-inventory-browser` | **Pasa hoy: 11/11** (30/11/2026, Chromium real y API simulada) | Los fallos documentados en `customer-sales-history.md` eran: `Page.enable` con sandbox, y `LOST_REPLY_SWITCH_AND_RETRY` por un doble de API desactualizado. Ya no se reproducen. Solo aparecen avisos de Watchpack sobre archivos del sistema en `C:\`, que no afectan. | Nada urgente. Para estabilidad: dejar constancia en `docs/testing.md` de cómo ejecutarla (desde `C:\`, sin sandbox en el perfil temporal) y añadirla a la lista de pruebas antes de I-3. |

Hay que arreglar antes de I-1 otro problema, detectado en F2-1: **la suite de la API depende de `catalog-api/.env`**. El cliente de Prisma generado dentro de `catalog-api` carga `.env` al importarse, y el doble de `inventory.test.ts` deja pasar `$executeRaw` al cliente real, así que esas pruebas pueden conectarse a la base del `.env`. Todas las pruebas de inventario deben fijar su propia `DATABASE_URL` hacia una base desechable y fallar si no la tienen.

## 8. Riesgos y orden propuesto

**Antes de I-1** (sin esquema):
- arreglar `test:inventory-postgres`;
- quitar la dependencia de `.env` en las pruebas de la API;
- aprobar las decisiones 3.1 a 3.6 y la opción de la hoja.

| Fase | Contenido | Debe tolerar en el despliegue simultáneo | Riesgos |
|---|---|---|---|
| **I-1** | Esquema aditivo: referencias 1:1 con relleno y trigger, categorías del dueño con `catalog_category_settings`, tipo, condición, atributos, código de barras, garantía, `searchKey`. Sin cambios de comportamiento. | **API antigua con el esquema nuevo:** crea artículos (alta, INV1, hoja) y el trigger les da referencia; no lee nada nuevo. **API nueva con el esquema antiguo:** no se publica antes de migrar (orden migración → push). Frontend sin cambios. | El relleno toma bloqueos sobre `inventory_items`: `lock_timeout` y un momento sin ventas. `searchKey` se calcula con SQL en la migración, barato según la medición. |
| **I-2** | API de referencias, variantes, categorías y búsqueda nueva; precio masivo (una versión de términos por variante, con el bloqueo de la cuenta por artículo en orden de `id`); deja de aceptar sobrescrituras nuevas. | **Frontend antiguo con la API nueva:** `GET /inventory/items` conserva su forma y su `q` (encuentra más, nunca menos); los campos nuevos son opcionales. **Frontend nuevo con la API antigua** (si se revierte la API): debe detectar la ausencia de campos y comportarse como hoy. | Recalcular `searchKey` en cada escritura que lo afecte. `dataVersion` debe cubrir los campos nuevos. |
| **I-3** | Interfaz de Inventario (R5), escaneo, hoja como importación y exportación (opción B), agrupar variantes con copia de compatibilidades (migración de `compatibility_sets`, sección 4.2). | La API nueva acepta lotes INV1 con y sin columnas v2. Un frontend antiguo no puede agrupar: nada se rompe. | La copia de compatibilidades es la operación más delicada de historial: ensayo con dos cuentas y eventos. |
| **I-4** | Averiados para `QUANTITY`: cubo en el libro (3.1), devoluciones dañadas que entran a averiado (empieza a escribirse `SALE_RETURN_DAMAGED`), reparar, proveedor y baja con pérdida copiada. | **API antigua con el esquema nuevo:** sus movimientos son `AVAILABLE` por defecto y cumplen las CHECK nuevas. El frontend antiguo ve los mismos disponibles. | Las CHECK del libro se sustituyen: ensayo sobre una copia de producción (solo filas sintéticas en local, nunca producción). Inicio debe seguir contando igual las devoluciones. |
| **I-5** | Unidades con IMEI: esquema, alta y escaneo, elegir la unidad **al confirmar** (3.2), cancelación y devolución; perfil de importación de IMEI. Después de Cartera F2. | Mientras no exista ninguna variante `UNIT`, todo es igual. La API nueva rechaza confirmar o convertir una línea `UNIT` sin unidades (`409 UNIT_REQUIRED`): un frontend antiguo solo lo vería si ya hubiera variantes `UNIT`, y estas solo se crean con el frontend nuevo. | Concurrencia de unidades con el bloqueo de la cuenta (unidades después de los artículos, en orden de `id`). Unicidad por dueño sin revelar otras cuentas. |
| **I-6** | Garantías: días copiados al confirmar, fin al entregar en `sale_line_warranties` (3.5), consulta por IMEI o venta, reclamos con cambio o rechazo. | Las ventas anteriores no tienen garantía: «sin garantía registrada». El frontend antiguo ignora el bloque nuevo. | Un cambio por garantía mueve existencias (averiado y salida) sin venta ni dinero: origen nuevo `WARRANTY` en el libro. |
| **I-7** | Vender con chips de variantes, categorías y escáner; servicios con precio manual si se aprueba 3.3. | Vender antiguo sigue funcionando con la búsqueda de I-2. | La excepción de precio manual (3.3) necesita pruebas propias de autorización. |

**Fuera de las fases de inventario:** Catálogo (R6 + F1f) para la tienda por referencia, categorías heredadas, retirada de las sobrescrituras (4.3) y decisión sobre las ofertas (3.6). Servicio técnico (F4) después de I-6.

## 9. Decisiones que necesita el dueño antes de I-1

1. Cubo en el libro de movimientos para averiados y en proveedor (3.1).
2. Unidad con IMEI elegida al confirmar; la conversión de pedidos con `UNIT` elige unidades o crea un borrador (3.2).
3. Excepción de precio manual solo para servicios (3.3).
4. Ofertas del catálogo: promoción del catálogo o precio de oferta en el inventario (3.6).
5. Hoja de inventario: opción A, B (recomendada) o C (sección 5).
6. Productos solo de catálogo: convertirlos en artículos con stock 0 o mantenerlos aparte (4.4, paso 5).
