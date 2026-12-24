# Contrato del Catálogo (tienda) — v1

Estado: **aprobado por el dueño** (2026-12-07). C-1 (`74dfc4d`), C-1b (`79d0283`), C-2 (`bd6261b`, con la migración aplicada), C-3 (`9879561`, sin migración), C-4 (`1fa4c7f`, sin migración), C-5 (`02a1b8d`, sin migración) y C-6 (`da57b98`, sin migración) están publicadas. C-7 (`6980c9a`, sin migración) y C-7b (`96841aa`) están publicadas; C-7b, con su migración aplicada por el dueño el 09/12/2026 ([runbook](despliegue-c-7b.md)). C-8 (`b2a2b27`) y C-8b (despliegue 1 en `3dbab4b`; despliegue 2 en `2110340`, con la migración `20261210200000_drop_legacy_catalog` aplicada por el dueño el 10/12/2026, [runbook](despliegue-c-8b.md)) están publicadas. **El bloque Catálogo está cerrado** (10/12/2026, decisión del dueño).
Sustituye el funcionamiento actual del catálogo como «segundo inventario». Depende de `docs/inventory-v2-contract.md`, `docs/sales-contract.md` (sección 15, rebajas) y `docs/catalog-diagnosis.md` (C-0).

## 1. Propósito

El Catálogo pasa a ser **solo la tienda**: cómo se ve, qué se muestra y en qué orden. Todo dato del producto (nombre, descripción, marca, precio, oferta, categoría, fotos y existencias) vive en el **inventario** y la tienda lo lee; no lo copia ni lo sobrescribe. Los datos del negocio (nombre, logo, WhatsApp, dirección, horario, redes, NIT, condiciones de cotización) pasan a **«Mi negocio»** en Ajustes.

## 2. Punto de partida (datos reales, 2026-12-07)

- Inventario: 61 variantes. Publicaciones (`InventoryPublication`): 0. Publicar desde Inventario nunca funcionó.
- Tienda (`products`): 2 productos en toda la plataforma, los 2 solo del catálogo, ninguno unido al inventario.
- 6 catálogos (dos se llaman «1Hora»), todos del dueño o de prueba. No hay otros usuarios reales. Entre todos: 13 pedidos (en un «1Hora»), 0 pedidos convertidos en venta, 2 banners, 1 foto de producto.
- Hallazgos de C-0 que este contrato corrige: una oferta puede tumbar la tienda con un 500; la tienda muestra el stock exacto; los pedidos no guardan la variante; `PRICE_CHANGED` no detecta ofertas; el cierre de cuenta no borra fotos del inventario; `Product.price` es `INT`.

## 3. Decisiones del dueño (cerradas)

| # | Decisión |
|---|---|
| D1 | Un negocio por cuenta. |
| D2 | Una sola tienda por cuenta, **creada nueva**. Los 6 catálogos actuales se **borran por completo**, con sus productos, banners, categorías, reseñas e imágenes en el almacenamiento (2026-12-07). |
| D3 | Fuente única: la tienda lee del inventario; sin sobrescrituras. |
| D4 | Existencias públicas: «Disponible», «Últimas unidades» o «Agotado»; nunca el número. Los agotados se pueden pedir. |
| D5 | «Últimas unidades» cuando el stock disponible es ≤ 2, o ≤ el stock mínimo de la variante si tiene uno (> 0). |
| D6 | Productos nuevos se publican solos si tienen precio y foto; se ocultan con un interruptor. |
| D7 | Los 61 artículos existentes empiezan **ocultos**. |
| D8 | Servicios (`SERVICE`) no se muestran en la tienda. |
| D9 | «Modelo» y «especificaciones» de la tienda pasan a la descripción del inventario. |
| D10 | Ofertas: viven en la variante del inventario y valen igual en la tienda y en Vender. Se activan en este bloque. |
| D11 | Los 2 productos que solo están en la tienda se borran con sus catálogos (D2). El asistente «Pasar al inventario» ya no hace falta y sale del bloque. |
| D15 | Reseñas antiguas: se borran con sus catálogos; la tienda nueva no muestra reseñas por ahora. |
| D16 | Imágenes huérfanas en el almacenamiento (archivos sin fila que los use) se eliminan con una limpieza que primero muestra la lista y solo borra con confirmación del dueño. |
| D12 | Como no hay otros usuarios, el cambio se hace para toda la plataforma de una vez (sin interruptor por cuenta). Se conserva un interruptor global solo para volver atrás. |
| D13 | Los pedidos guardan la variante pedida. |
| D14 | Categorías: las del inventario; el catálogo solo las oculta y las ordena. |
| D17 | Precio al convertir un pedido en venta: se respeta el del pedido, el que vio el cliente ([contrato de ventas, 9](sales-contract.md#9-conversión-de-pedidos)). Si el precio vigente es distinto, la pantalla lo avisa. Desde C-5, la pantalla dice que se respeta el precio del pedido y muestra los dos precios (2026-12-07). |
| D18 | Interruptor global: como ya no quedan catálogos antiguos, desde C-4 la tienda lee del inventario por defecto. El interruptor solo sirve para volver al código anterior y se retira en C-8 (2026-12-07). **Retirado en C-8.** |

## 4. Modelo

### 4.1 Lo que se lee del inventario (sin copiar)
- Referencia (`inventory_products`): nombre base, marca, descripción, categoría, foto principal, tipo, archivado.
- Variante (`InventoryItem`): atributos (diseño, color, capacidad…), condición, fotos, precio (`ItemCommercialTerms.unitSalePrice`), oferta (4.2), stock disponible (balde `AVAILABLE`; en `UNIT`, unidades disponibles) y stock mínimo.
- Nunca sale a la tienda: costo, SKU, código de barras, IMEI, proveedor, baldes `DAMAGED`/`AT_SUPPLIER`, movimientos, garantías internas, el número de stock.

### 4.2 Oferta (nuevo, en la variante)
- Campos: `offerPrice BigInt?`, `offerStartsOn date?`, `offerEndsOn date?` (fechas de Bogotá AAAA-MM-DD, inclusivas).
- Reglas: `0 < offerPrice < unitSalePrice`; las dos fechas son obligatorias si hay oferta; `offerEndsOn ≥ offerStartsOn`.
- Si el precio de lista baja hasta igualar o quedar por debajo de la oferta, la oferta deja de aplicar (no se borra; la interfaz avisa).
- Cambiar o quitar una oferta no toca ventas ni pedidos ya hechos (guardan su copia).
- **Esquema (C-2):** el CHECK `item_commercial_terms_offer_check` exige las tres columnas juntas o ninguna, un precio mayor que 0 y fechas en orden. El trigger `item_commercial_terms_offer_guard` exige `offerPrice < unitSalePrice` solo al crear o cambiar la oferta (error `ITEM_OFFER_NOT_BELOW_LIST_PRICE`; C-3 lo traduce). Enviar la misma oferta junto con un precio menor no es cambiarla. Una oferta que dejó de aplicar vuelve a aplicar si el precio de lista sube y sigue en fecha. Por eso `precioVigente` debe comparar siempre los dos precios. Cambiar la oferta sube `version`, como el precio.

### 4.3 Precio vigente (una sola función)
`precioVigente(variante, díaBogotá)` = `offerPrice` si la oferta aplica ese día, si no `unitSalePrice`.
La usan **la tienda, la creación de pedidos y Vender**. Nadie más calcula precios.
- Vender: el precio de lista de la línea es el precio vigente. La rebaja de V-1 se mide contra él (no se puede subir por encima; motivo obligatorio igual que hoy).
- La línea de venta guarda además si había oferta (`offerApplied`) para reportes.
- `PRICE_CHANGED` compara contra el precio vigente, así que detecta ofertas que empiezan o vencen.

**Implementación (C-3):** `catalog-api/src/services/current-price.ts`.
- `precioVigente(términos, díaBogotá)` devuelve `{ listPrice, currentPrice, offerApplied, offer }`. El `status` de la oferta es `ACTIVE`, `SCHEDULED`, `EXPIRED` o `PAUSED` (en fecha, pero el precio de lista no la supera). El día sale de `bogotaToday`.
- La usan el borrador y el cobro de Vender, la conversión de pedidos, la cotización y el pedido de la tienda, los productos publicados y todas las lecturas de Inventario.
- **Leen el precio de lista a propósito:** editar el precio (ficha, alta, precio masivo), la hoja y su exportación, el valor de las existencias y la copia de «Publicar en catálogo», que dejaría fija una oferta ya vencida.
- **Pedidos:** en un producto vinculado al inventario, la línea guarda `offerApplied` si se cobró la oferta de la variante. El precio propio de la publicación sigue mandando. Una promoción más baja del producto del catálogo también gana, y entonces no es la oferta. La respuesta pública no cambia hasta C-4.
- **Pedido → venta:** se compara con el precio vigente al convertir. Si difiere, se pide confirmar y la venta conserva el precio del pedido ([contrato de ventas, 9](sales-contract.md#9-conversión-de-pedidos)).
- **API de ofertas:** [contrato de inventario, 9.9](inventory-v2-contract.md#99-ofertas-de-la-variante-catálogo-c-3).

### 4.4 Visibilidad en la tienda (nuevo, en la referencia)
- `storeHidden boolean`: `false` por defecto para referencias nuevas; la migración lo pone en `true` para todas las existentes (D7).
- Una variante es **elegible** si: la referencia no está archivada ni oculta, no es `SERVICE`, la variante está activa, tiene precio > 0 y hay al menos una foto (de la variante o la principal de la referencia).
- Una referencia aparece en la tienda si tiene al menos una variante elegible. Solo se muestran sus variantes elegibles.
- La interfaz dice por qué algo no sale («Sin foto», «Sin precio», «Oculto», «Servicio»).

**Implementación (C-4):** `catalog-api/src/services/store-eligibility.ts` es el único módulo que decide y devuelve los motivos (`ARCHIVED`, `HIDDEN`, `SERVICE`, `CATEGORY_HIDDEN`, `NO_PRICE`, `NO_PHOTO`).
- No existe un estado «activa» por variante: una variante está activa si su referencia lo está.
- La foto de otra variante no cuenta: sin foto principal en la referencia, la variante necesita la suya.

**Implementación (C-5), para el dueño** ([rutas](inventory-v2-contract.md#910-mostrar-en-la-tienda-catálogo-c-5)):
- `storeState`, en el mismo módulo, resume la referencia: sale si una variante es elegible; si no, lleva los motivos de todas.
- «Mostrar en tienda» solo cambia `storeHidden`. Mostrar algo sin foto o sin precio se permite: «Se mostrará cuando tenga foto y precio».
- Filtros de Inventario: «En tienda»; «Ocultos» (los ocultó el dueño o la migración); «No salen en tienda» (no están ocultos, pero les falta foto o precio, o su categoría está oculta). Un servicio no está en ninguno de los tres ni lleva etiqueta.

### 4.5 Existencias públicas
Por variante: stock disponible `0` → «Agotado»; `≤ umbral` → «Últimas unidades»; si no → «Disponible». Umbral = `minimumStock` si es > 0, si no 2. Por referencia (tarjeta): el mejor estado de sus variantes. La API pública devuelve solo el estado, nunca el número.

**Implementación (C-4):** `catalog-api/src/services/public-availability.ts`. El número tampoco sale con el interruptor en `legacy`.

### 4.6 Ajustes de la tienda (nuevo)
- `store_category_settings(ownerId, categoryId, hidden, position)`: ocultar y ordenar categorías del inventario. Una referencia de una categoría oculta no sale. Sin categoría → grupo «Otros».
- Sin fila, la categoría se ve y va en la posición 0. Al eliminar una categoría en Inventario, sus ajustes se van con ella.
- Destacados: `featuredAt` en la referencia; máximo 5 (regla actual).
- Banners: se mantienen; su destino «producto» pasa a apuntar a una referencia. Si el destino deja de ser visible, el banner se omite (comportamiento actual).
- Diseño: plantilla, tema y distribución se quedan en el catálogo principal.

**API pública (C-4)**, bajo `/api/public/catalogs/:publicId`, con lista blanca de campos en `catalog-api/src/services/public-store.ts`. El dinero va como texto y las fechas, como día de Bogotá.

| Ruta | Respuesta |
|---|---|
| `GET /` | `catalog`: `source: "INVENTORY"`, negocio, diseño, `categories` (`id`, `name`), `products`, `featuredProductIds` y `banners`. Cada producto es una referencia: `id`, `name`, `brand`, `description`, `category`, `images` (una), `featured`, `price` (`min`, `max`, `listPrice`, `offerEndsOn`), `hasOffer`, `availability`, `variantCount`, `variantId` (solo si tiene una variante) y, desde C-6, `variantLabels` Desde I-10, `modelNames`: los nombres y alias de los modelos verificados en los que sirven sus variantes, también con la marca delante («Samsung A37»), solo para buscar ([contrato de Inventario, 9.15](inventory-v2-contract.md#915-i-10-implementada-compatibilidades-simples-también-sirve-para)). |
| `GET /?view=store` | Solo el negocio y el diseño |
| `GET /products/:productId` | `catalog` (negocio y diseño) y `product`, con `variants`: `id`, `label`, `images`, `price`, `listPrice`, `offerEndsOn`, `availability` y, desde I-10, `compatibleModels` (nombres de los modelos verificados: «También sirve para»). Desde C-9b, `modelLabels`: los mismos modelos, cada uno con `name` y `labels` (nombres y alias, también con la marca delante), solo para buscar en el selector; nunca SKU ni códigos |
| `POST /quote` | Recibe `items` (`inventoryItemId`, `quantity`, `unitPrice?`). Devuelve `quote`: `available`, `priceChanged`, `total` y `lines` |
| `POST /orders` | Recibe los datos del cliente e `items` (`inventoryItemId`, `quantity`, `unitPrice` obligatorio) |

- La referencia se busca por `id`: no hay slug.
- Solo salen las categorías con productos visibles. «Otros» va al final.
- Destacados: los cinco más recientes. La página los muestra si hay al menos tres (regla anterior).
- Las rutas de reseñas responden 404 (D15).
- **Deuda técnica, paginación:** la lista va en una sola respuesta. Con 10 000 variantes en 2 500 referencias y direcciones de foto de longitud real son 2,8 MB; comprimida, 439 KB con gzip o 412 KB con brotli. La página que recibe el navegador lleva la lista dentro: 3,3 MB, 459 KB con gzip. Las descripciones del ensayo son iguales entre sí, así que una tienda real de ese tamaño comprimirá menos. Paginar obliga a pasar al servidor la búsqueda, los filtros y el orden, que hoy hace el navegador.
- **Compresión:** la API no comprime por sí misma; según su documentación, lo hace Render delante de ella, y Vercel con la página ([cómo comprobarlo](despliegue.md#comprobar-resultado-y-recuperar)).
- **Búsqueda por variante (C-6):** el navegador busca todas las palabras, sin acentos ni mayúsculas, en el nombre, la marca, la descripción, la categoría, `variantLabels` (las etiquetas de las variantes elegibles) y, desde I-10, `modelNames` (los modelos en los que sirven). `searchKey`, el SKU, el código de barras y el IMEI no viajan en la respuesta pública, así que no se pueden buscar ni averiguar (sección 7).

**Interruptor (D18): retirado en C-8.** La tienda lee solo del inventario; si `STORE_SOURCE` sigue definida en la API, se ignora ([despliegue de C-8](despliegue-c-8.md)).

### 4.7 «Mi negocio» (nuevo: `business_profiles`, uno por dueño)
Nombre comercial, logo, descripción, WhatsApp y mensaje sugerido, teléfono, correo, dirección, horario, mapa, redes, NIT, condiciones de cotización y país (para WhatsApp). Empieza vacío (no se copia nada de los catálogos borrados); la tienda no se puede activar sin nombre comercial y WhatsApp. Tienda, cotizaciones, recibos y recordatorios leen de aquí.

**Columnas (C-2):** `businessName` (100), `logoUrl` (2048), `description` (500), `whatsappPhone` (16), `whatsappMessage` (500), `phone` (30), `email` (254), `address` (250), `businessHours` (500), `mapUrl`, `instagramUrl`, `facebookUrl` y `tiktokUrl` (2048), `nit` (30), `quotationTerms` (4000) y `country` (2 letras mayúsculas, `CO`). Son los nombres y largos que ya usa el catálogo. Además, `version`, `createdAt` y `updatedAt`.

**Implementación (C-7, sin migración).** Rutas privadas, siempre de la ficha de la cuenta que tiene la sesión:

| Ruta | Qué hace |
|---|---|
| `GET /business-profile` | `{ saved, version, profile }`, con el logo firmado. Sin ficha, `saved` es `false`, `version` es 0 y `profile` propone los datos de la tienda. No escribe |
| `PUT /business-profile` | Guarda la ficha completa, con `operationId` y `expectedVersion` (0 la primera vez). El primer guardado la crea y conserva el logo de la propuesta |
| `POST` y `DELETE /business-profile/logo` | Sube o quita el logo, con `operationId` y `expectedVersion`. El archivo va a `<cuenta>/business/` |

- **Errores:** 400 `INVALID_BUSINESS_INPUT`, con un mensaje en español por campo en `fields`; 409 `VERSION_CONFLICT`, `IDEMPOTENCY_CONFLICT`, `BUSINESS_NOT_SAVED` (logo antes que los datos) y `BUSINESS_NEEDED_BY_STORE` (quitar el WhatsApp de una tienda publicada).
- **Un solo lector:** `datosDelNegocio(ownerId)` devuelve la ficha o, si la cuenta no tiene, los datos de la tienda. Lo usan la tienda pública y su vista previa, la cotización, los pedidos, Cartera, la regla de publicación y el borrado de la tienda. Con ficha no se mezclan: un campo vacío queda vacío aunque la tienda vieja lo tuviera.
- **Nada se copia solo.** Solo crean o cambian la ficha el dueño al guardar y el asistente de «Crear tienda», con los datos que pidió.
- **Cotizaciones emitidas:** conservan su copia del vendedor. Solo el logo es siempre el actual ([cotizaciones](quotations.md)).
- **Página abierta antes de C-7:** con ficha, `PUT /catalogs/:id` guarda el diseño si los datos del negocio llegan iguales; si son otros, o si cambia el logo, responde 409 `BUSINESS_ELSEWHERE` y no escribe nada.
- **Recibos:** los de la ficha, de crear la tienda y de publicarla guardan solo versiones e identificadores, nunca datos del negocio. Desde C-7b están en `store_operations` (7).
- **WhatsApp y país:** con `+` se acepta un número de cualquier país (`+57` exige 10 dígitos). Sin `+`, solo un celular colombiano, y solo si el país de la ficha es Colombia. La regla está en `whatsapp-phone` de la API y del panel. **Deuda:** los números locales de otros países.
- **Cierre de cuenta:** borra la ficha y encola su logo. La limpieza de huérfanos lo cuenta como archivo en uso.
- **Pantalla:** Ajustes → Mi negocio, en `/dashboard/cuenta/negocio`. Cuenta sigue en `/dashboard/cuenta`. En Catálogo → Diseño queda un resumen con «Editar en Mi negocio».

### 4.7b Tienda nueva
- Una por dueño (`@@unique([userId])` en la tienda). Se crea desde la pantalla Catálogo con un asistente corto: nombre visible, enlace (slug) y plantilla.
- Mientras «Mi negocio» no tenga nombre y WhatsApp, la tienda queda en borrador (no pública).

**Implementación (C-6, sin migración).** Rutas privadas en `/store`, siempre de la tienda de la cuenta. Las escrituras llevan `operationId` y un recibo idempotente; las lecturas no escriben.

| Ruta | Qué hace |
|---|---|
| `GET /store` | La tienda de la cuenta, o `null`. Incluye `published` y `missing` (`NAME`, `WHATSAPP`) |
| `GET /store/link?link=` | Dice si el enlace está libre |
| `POST /store` | Crea la tienda en borrador: `link`, `template` y, solo si faltan en «Mi negocio», `name` y `whatsappPhone`, que se guardan allí. Errores: `STORE_EXISTS`, `STORE_LINK_TAKEN` |
| `PUT /store/publication` | Publica o pasa a borrador. Sin nombre o WhatsApp responde `STORE_INCOMPLETE` con lo que falta |
| `GET /store/products` | Cifras y lista de las referencias, con filtro, búsqueda y categoría (24 por página) |
| `GET` y `PUT /store/featured` | Destacados: hasta 5 (`FEATURED_LIMIT`) |
| `GET` y `PUT /store/categories` | Orden y visibilidad. El `PUT` lleva la lista completa; si cambió en otra parte, `CATEGORY_LIST_CHANGED` y no se escribe nada |
| `GET /store/preview` | La misma respuesta que la API pública, también en borrador y solo para el dueño |

- **Borrador** es `catalogs.active = false`. Publicar también quita `archivedAt`.
- **El enlace se guarda en `publicId`** (y en `slug`). `publicId` ya es único en toda la base, así que dos cuentas no pueden tener el mismo. La tienda queda en `/c/<enlace>` y el enlace no se puede cambiar después. Las tiendas con `publicId` en formato UUID siguen funcionando.
- **Desde C-7**, el nombre, el WhatsApp y los demás datos del negocio son los de «Mi negocio» (4.7). `GET /store` dice en `businessSaved` si la cuenta ya tiene ficha.
- `PUT /catalogs/:id` tampoco publica una tienda incompleta ni le quita el WhatsApp a una publicada. Una tienda que ya era pública sin WhatsApp se puede seguir editando. `POST /catalogs` (pantalla anterior) crea en borrador y responde 409 si la cuenta ya tiene tienda.
- **Cifras:** cada referencia cuenta en un solo grupo, en este orden: oculta (ella o su categoría), sin foto, sin precio, en tienda.
- **Categorías:** una nueva aparece de primera hasta que el dueño guarda el orden.
- **Destacados:** uno que deja de salir en la tienda sigue ocupando cupo hasta que el dueño lo quita.
- **Banners:** el destino es una referencia o categoría del inventario, o un enlace. Se admite un destino oculto, que la tienda omite; `GET /catalogs/:id/banners` lo dice en `target`. Se rechazan los ajenos, los servicios y los archivados.
- **Pantalla:** `/dashboard/catalogo`, con la pestaña en `?seccion=`. Las rutas `/dashboard/catalogos/...` redirigen a ella. La lista de pedidos pasó, sin rediseño, a `/dashboard/ventas/pedidos`.
- **Vista previa:** la página `/vista-previa`, dentro de un marco con el ancho real de cada dispositivo. Lee `/store/preview` con la sesión del dueño; no guarda nada y solo puede enmarcarla el propio panel (`X-Frame-Options: SAMEORIGIN`).

### 4.7c Borrado de catálogos antiguos
- Acción del dueño desde la app (nunca un script de Claude contra producción): «Eliminar catálogo definitivamente», escribiendo el nombre para confirmar.
- En una transacción borra banners, categorías, productos, imágenes de producto, reseñas y pedidos del catálogo; encola en `product_image_cleanup_tasks` cada archivo (fotos, banners, logo, imágenes de categoría) para que el trabajador actual los quite del almacenamiento.
- Si un pedido del catálogo ya se convirtió en venta, la venta no se toca: el borrado se bloquea con un mensaje claro y se decide caso por caso (ver 12).
- Limpieza de huérfanos (D16): herramienta de administración que compara los archivos de los buckets con las filas que los usan, muestra cuántos y cuáles sobran, y solo borra cuando el dueño confirma. Primero en modo lista.

**Implementación (C-1b, sin migración):**

- `GET /catalogs/:id/deletion-preview` da el resumen y no escribe. `POST /catalogs/:id/delete-permanently` recibe `operationId` y `name`. El nombre se compara exacto, salvo los espacios repetidos o de los extremos, que no se ven en pantalla.
- El recibo idempotente (`CATALOG_DELETE`) va en `store_operations` desde C-7b; antes, en `compatibility_operations`. No tiene clave foránea al catálogo, así que lo sobrevive. Guarda cantidades, no nombres.
- Bloqueos: cuenta (`lockAccountForMoney`) → recibo → pedidos por `id` → catálogo. Después comprueba el nombre y las ventas.
- Orden del borrado: cola de archivos → operaciones de cliente → líneas de pedido → pedidos → marcadores de borrado → publicaciones → reseñas → fotos → productos → categorías → banners → catálogo → recibo.
- Solo se encolan archivos de la carpeta del catálogo. El trabajador comprueba que ninguna fila use el archivo antes de quitarlo.
- `DELETE /catalogs/:id` sigue para las páginas ya abiertas: rechaza un catálogo con pedidos y ahora también encola sus archivos.
- **Desde C-7**, el nombre que se escribe es el de «Mi negocio», si hay ficha. La ficha y su logo se conservan al borrar la tienda; sin ficha, los datos del negocio se borran con ella.
- Huérfanos: `GET /admin/storage/orphans` y `POST /admin/storage/orphans/delete`, en la pantalla `/admin`. Recorre `product-images`, el único bucket que usa la aplicación. Detalle: [informe de huérfanos](product-image-orphan-report.md).

### 4.8 Pedidos
- `OrderItem` agrega `inventoryItemId` (variante), `productRefId` (referencia), copia del nombre de la variante (p. ej. «Forro iPhone 13 · Mármol») y si había oferta.
- Importes del pedido pasan a `BigInt` (`unitPrice`, `subtotal`, `Order.total`) ampliando las columnas, sin convertir datos viejos con pérdida.
- **Esquema (C-2):** `variantLabel` admite 500 caracteres. La línea no tiene dueño propio, así que la clave foránea no puede ser compuesta: el trigger `order_items_inventory_guard` comprueba que la variante y la referencia son del dueño del catálogo y que la variante pertenece a esa referencia al guardar el pedido. Las dos claves son `RESTRICT`.
- El servidor recalcula con `precioVigente`; si difiere de lo que vio el cliente, responde `PRICE_CHANGED` con el precio nuevo (mensaje claro, sin código en crudo).
- Pedir un agotado está permitido (D4); el pedido no reserva ni descuenta stock. El stock solo se mueve al convertir el pedido en venta (flujo actual).
- Convertir pedido → venta usa directamente la variante guardada.

**Implementación (C-4):**
- La línea guarda `inventoryItemId`, `productRefId`, `variantLabel`, `offerApplied` y los importes. `productName` es el nombre completo («Forro iPhone 13 · Mármol negro»), el que usan WhatsApp y el PDF.
- El alta comprueba primero la clave de idempotencia. Un reintento devuelve el pedido guardado aunque el precio haya cambiado.
- Errores, con mensaje en español: 404 `VARIANT_NOT_FOUND` (ajena o inexistente), 409 `VARIANT_UNAVAILABLE` (no elegible), 409 `PRICE_CHANGED` (con la cotización nueva) y 409 `STORE_UPDATED` (líneas del formato anterior).
- El pedido no bloquea filas del inventario.

### 4.9 Tabla `products` (antigua)
Queda vacía tras el borrado de los catálogos antiguos (D2). No se crean productos nuevos en ella.

**C-8 (sin migración):** se retira el código que la escribía o la leía para la tienda: el interruptor, `/products`, `/product-images`, `/categories`, `/reviews`, `/inventory/publications`, `GET /catalogs/:id/featured` y la oferta antigua (`salePrice`, `saleStartsAt`, `saleEndsAt`). Responden el 404 genérico. Hasta C-8b la siguen leyendo solo el cierre de cuenta, el borrado de catálogo, la limpieza de archivos y la conversión de pedidos anteriores a C-4 ([detalle](despliegue-c-8.md#1-qué-se-retira-en-c-8)).

**C-8b (con migración):** borra `products`, `product_images`, `product_reviews`, `categories`, `"InventoryPublication"` y `order_items.productId`, si la consulta previa las da vacías. Se publica en dos despliegues: primero el código que no las usa, después la migración ([runbook](despliegue-c-8b.md)).

## 5. Pantallas

- **Catálogo (R6), solo diseño:** vista previa, enlace para compartir, plantilla y tema, banners, destacados, orden y visibilidad de categorías, y una lista de productos con interruptor «Mostrar en tienda» y filtros (En tienda, Ocultos, Sin foto, Sin precio). Al tocar un producto se abre su ficha en **Inventario**; no se edita nada del producto desde aquí.
- **Inventario:** interruptor «Mostrar en tienda» y motivo si no es elegible; oferta en la variante (precio y fechas) con aviso si el precio de lista la anula.
- **Vender:** muestra el precio de oferta y una etiqueta «Oferta» en la línea.
- **Ajustes → Mi negocio:** identidad, contacto, ubicación y horario, redes y cotizaciones, con un solo «Guardar».
- **Crear tienda:** asistente corto (enlace y plantilla, más el nombre y el WhatsApp si «Mi negocio» no los tiene) cuando la cuenta no tiene tienda.
- Se retira del Catálogo: crear o editar productos, precios, stock, importar/exportar y «Publicar en catálogo».

### 5.1 Selector de variantes en la ficha pública (C-9)

Código: `components/public/PublicVariantPicker.tsx` y `searchVariants` en `lib/public-search.ts` (`catalog-generator`). Sin migración; C-9b agrega `modelLabels` al detalle de la API.

- **Hasta 12 variantes:** todas como botones, en el orden de la API, igual que antes.
- **Más de 12:**
  - La ficha abre sin variante elegida (decisión del dueño, 14/12/2026): muestra el precio más bajo, con «Desde» si varían, y el botón del carrito dice «Elige tu modelo». Al pulsarlo lleva al campo de búsqueda, sin añadir nada.
  - «Elegida: …» arriba del selector («Aún no has elegido tu modelo» al abrir); queda fija al borde de la pantalla mientras se recorre la lista, también si la búsqueda deja fuera a la elegida.
  - «Busca tu modelo» filtra al escribir por la etiqueta de la variante. Cada palabra debe estar, sin tildes, mayúsculas, espacios ni guiones («note13» encuentra «Redmi Note 13»). El signo + sí cuenta («S23+»).
  - Se muestran las 12 primeras y «Ver todas (67)»; con una búsqueda, las 12 primeras de los resultados. Al escribir se vuelve a las 12 primeras.
  - Las agotadas van al final, con «Agotado». Se pueden elegir y pedir (D4).
  - Sin resultados: «No encontramos ese modelo. Escríbenos por WhatsApp.» y el botón «Preguntar por WhatsApp», con el producto y lo buscado en el mensaje. Si la tienda no tiene WhatsApp, solo la primera frase.
- **Accesibilidad:** el campo tiene etiqueta y el número de resultados está en un `role="status"`. Las variantes son botones de opción nativos (Tab, espacio y flechas). «Ver todas» lleva el foco a la primera que estaba oculta, sin elegirla.
- **Compatibilidad (I-10):** la búsqueda también mira los modelos en los que sirve cada variante (`modelLabels`), cada uno por separado y con su marca y sus alias. «A37», «Galaxy A37» y «Samsung A37» (C-9b) encuentran el forro «A36», y el botón dice «Sirve para Galaxy A37» (el nombre del modelo tal como está en Inventario). Van después de los que coinciden por su etiqueta. Con una API anterior a C-9b, que no envía `modelLabels`, busca solo por el nombre del modelo. La etiqueta propia de la variante se busca tal como está escrita: «Samsung A36» no encuentra la variante «Galaxy A36» si «Galaxy A36» no está también entre sus compatibilidades. Mejora menor pendiente: que la marca de la referencia también cuente en esta búsqueda.
- **WhatsApp en celular (C-9b, menos de 640 px de ancho):** el botón flotante nunca tapa el selector. Con el selector a la vista se reduce a un icono de 48 px en la esquina; si el selector llega a la franja inferior donde está el botón, se oculta (tampoco se alcanza con Tab). Al salir de esa zona vuelve completo. No se oculta siempre porque en una ficha con pocas variantes el selector se ve casi todo el tiempo y la tienda se quedaría sin WhatsApp. En pantallas más anchas y en las demás páginas no cambia.
- **Botón principal en TECH y GRID sin paleta (C-9b):** «Añadir al pedido» y «Elige tu modelo» llevan texto oscuro `#071421` sobre menta: contraste 11,3:1 (14,1:1 con el puntero encima). Antes era blanco. Con paleta no cambia.
- **Línea sobre el nombre:** es la marca (o el nombre de la tienda si no tiene marca), no la categoría. La categoría está en la ruta («Tienda / Forros») y sobre la foto. Sin categoría, la tienda escribe «Otros».

## 6. Casos límite

- Referencia archivada o oculta con pedidos abiertos: el pedido sigue con su copia; la tienda deja de mostrarla.
- Variante sin foto pero referencia con foto principal: elegible, usa la foto de la referencia.
- Todas las variantes agotadas: la referencia sale como «Agotado» y se puede pedir.
- La oferta vence con un pedido a medio llenar: `PRICE_CHANGED` al enviarlo.
- Categoría borrada en el inventario: sus referencias pasan a «Otros»; su ajuste de tienda se ignora.
- Variante `UNIT` (IMEI): se muestra la variante, nunca las unidades ni sus IMEI.
- Usado/reacondicionado: la condición se muestra como parte del nombre de la variante.
- Precio de lista ≤ oferta: se muestra el precio de lista sin etiqueta de oferta.
- Enlaces y banners viejos que apuntaban a un producto archivado: se omiten, sin 404 ni 500.

## 7. Privacidad y seguridad

- Toda lectura y escritura de ajustes filtra por `ownerId`; FK compuestas con `ownerId`.
- La API pública usa una lista blanca de campos (4.1). Pruebas que fallan si aparece costo, SKU, IMEI o un número de stock.
- El cierre de cuenta borra las fotos del inventario (C-1) y la ficha de «Mi negocio» con su logo (C-7).
- **Recibos de la tienda (C-7b):** el borrado de catálogo, crear y publicar la tienda, destacados, categorías y «Mi negocio» guardan su recibo en `store_operations` (`ownerId`, `operationId`, `kind`, `requestHash`, `result`, `createdAt`; clave `(ownerId, operationId)`). `result` guarda solo identificadores, estados y cantidades: un CHECK rechaza cualquier texto que no sea un identificador bajo una clave terminada en `Id`. Repetir una operación devuelve el mismo `result`; lo que muestra la pantalla (la tienda, la ficha, las categorías) se vuelve a leer.
- **Inmutables hasta el cierre:** un trigger rechaza todo `UPDATE` y solo permite `DELETE` cuando la cuenta está cerrada. El worker del cierre los borra al terminar; si el cierre terminó con una API anterior, la revisión de cada 5 minutos los borra después.
- **Migración de C-7b:** copió los recibos de la tienda de `compatibility_operations` quitando nombres, WhatsApp y demás datos (los de C-6 guardaban la tienda entera y los de categorías sus nombres) y los borró de allí; los de cuentas ya cerradas solo se borraron. Desde entonces un trigger rechaza recibos de la tienda en `compatibility_operations`. Los recibos de Inventario y Garantías siguen en esa tabla, intactos.
- Lecturas públicas no escriben; ningún código de error en crudo.

## 8. Integración

- Inventario: fuente de todo; cada cambio se ve en la tienda sin publicar.
- Ventas: misma función de precio; pedido → venta con la variante.
- Cartera: sin cambios.
- Servicio técnico (F4): los servicios siguen fuera de la tienda.
- Campana (F7): futuro aviso de «pedido nuevo».

## 9. Fases

| Fase | Contenido | Migración |
|---|---|---|
| C-1 (publicada) | Arreglo del 500 por oferta, preparar el retiro del stock exacto, cierre borra fotos del inventario, líneas base visuales. | No |
| C-1b (publicada) | «Eliminar catálogo definitivamente» (4.7c) y limpieza de imágenes huérfanas en modo lista + confirmación. El dueño borra sus 6 catálogos desde la app. | No |
| C-2 (publicada, `bd6261b`; migración aplicada, [runbook](despliegue-c-2.md)) | Esquema: `storeHidden` (existentes en `true`), oferta en la variante, `offerApplied` en la línea de venta, ajustes de categoría, destacados en la referencia, `business_profiles` (vacío), una tienda por dueño, variante y `BigInt` en pedidos. Sin cambios de comportamiento. Va después de C-1b. | Sí |
| C-3 (publicada, `9879561`) | API de precio único: `precioVigente` en Vender y pedidos; ofertas editables en la API de inventario; `PRICE_CHANGED` con ofertas. | No |
| C-4 (publicada, `1fa4c7f`) | API pública de la tienda desde el inventario (detrás del interruptor global); pedidos guardan la variante; estado de existencias. | No |
| C-5 (publicada, `02a1b8d`) | Interfaz Inventario: «Mostrar en tienda», motivo de no elegible, oferta en la variante; Vender con etiqueta de oferta; Pedidos dice qué precio usa al convertir. | No |
| C-6 (publicada, `da57b98`) | Interfaz Catálogo R6 (solo diseño) + asistente «Crear tienda». Búsqueda de la tienda por etiqueta de variante, sin `searchKey` (4.6). El rediseño de Pedidos no entra: es R3b. | No |
| C-7 (publicada, `6980c9a`) | Ajustes → «Mi negocio»; tienda, cotizaciones, pedidos, Cartera y WhatsApp leen de aquí; la tienda no se publica sin nombre y WhatsApp. | No |
| C-7b (publicada, `96841aa`; migración aplicada, [runbook](despliegue-c-7b.md)) | Seguridad: los recibos de la tienda pasan a `store_operations`, sin datos personales, y se borran con el cierre de cuenta (7). Sin cambios visibles. | Sí |
| C-8 (publicada, `b2a2b27`; [runbook](despliegue-c-8.md)) | Retirar el interruptor global (D18), los productos, categorías y reseñas del catálogo, «Publicar en catálogo» y la oferta antigua; `/admin` cuenta las tiendas con referencias visibles. | No |
| C-8b, despliegue 1 (publicada, `3dbab4b`; [runbook](despliegue-c-8b.md)) | El código deja de usar las tablas antiguas y funciona con ellas o sin ellas; se retiran las rutas de catálogos sin uso; «Publica tu tienda» usa la regla de Catálogo. | No |
| C-8b, despliegue 2 (en pausa hasta después de I-8) | Migración que borra las tablas del catálogo antiguo y `order_items.productId` (4.9). | Sí |
| C-9 (publicada, rama `c-9`) | Selector de variantes con búsqueda, también por compatibilidad, cuando son más de 12 (5.1). | No |
| C-9b (publicada, rama `c-9b`) | «Samsung A37» en el selector (`modelLabels` en el detalle), el botón de WhatsApp no tapa las opciones en celular y contraste del botón principal en TECH y GRID sin paleta (5.1). | No |

Cada fase con migración sigue el runbook: consulta previa, el dueño aplica con `prisma migrate deploy`, confirma con SQL y luego autoriza el push.

## 10. Criterios de salida del bloque

**Cerrado el 10/12/2026.** C-8b está aplicada (migración `20261210200000_drop_legacy_catalog`, aplicada por el dueño) y publicada (`main` en `2110340`): las tablas antiguas ya no existen y ningún código las nombra. El dueño da el bloque por cerrado.


- La tienda pública muestra solo referencias elegibles del inventario, con precio vigente y estado de existencias, sin números de stock.
- Un cambio de precio, oferta, foto o stock en Inventario se ve en la tienda sin otro paso.
- Una oferta tiene el mismo precio en la tienda, en el pedido y en Vender.
- Los pedidos nuevos guardan la variante y se convierten en venta sin elegir el producto de nuevo.
- La pantalla Catálogo no permite editar datos del producto.
- Los 6 catálogos antiguos están borrados y el almacenamiento no tiene imágenes huérfanas.
- «Mi negocio» existe y la tienda lo usa.
- Lint, test y build pasan; ensayos `*-postgres` de la migración pasan en local.
- No queda código del catálogo antiguo ni sus tablas (C-8 y C-8b).

## 11. Fuera de este bloque

Varias tiendas por cuenta; carrito con pago en línea; reserva de stock por pedido; reseñas nuevas; servicios en la tienda; dominios propios; retirar la API `/inventory/workbook` (fase aparte).

## 12. Decisiones abiertas

Ninguna.

**Tienda pública** (decisiones del dueño, 2026-12-07): la foto de otra variante no hace elegible a una variante sin foto (4.4); los destacados se muestran si hay al menos 3; las categorías sin productos visibles no salen (4.6).

**Precio al convertir un pedido e interruptor global** (decisiones del dueño, 2026-12-07): D17 y D18, en la sección 3.

**Filtro «No salen en tienda»** (decisión del dueño, 2026-12-08): no incluye los ocultos (4.4).

**Pantalla Pedidos** (decisión del dueño, 2026-12-08): su rediseño es la fase R3b, no C-6.

**Oferta frente a precio de lista** (decisión del dueño, 2026-12-07): la base valida la oferta solo al crearla o cambiarla, con un trigger. Bajar el precio de lista se permite y la oferta deja de aplicar sin borrarse (4.2).

Consulta del 2026-12-07: ningún pedido de los catálogos antiguos se convirtió en venta, así que el borrado no toca Ventas. Los clientes creados desde esos pedidos se conservan (son del dueño, no del catálogo).

## 13. M-1: tienda con marca propia y plantilla «Tecnología Pro»

Implementada en la rama `m-1` (23/12/2026), con la migración aditiva `20261225100000_store_brand`. Referencia visual exacta: `docs/diseno/voltinix-tienda.html`. Paletas y plantillas en general: [paletas del catálogo](../catalog-generator/docs/catalog-themes.md).

Cada negocio puede poner en su tienda su nombre, su logo, sus colores y sus textos, y encender o apagar cada sección. Solo la plantilla «Tecnología Pro» usa la marca; las demás no cambian. **No cambia ninguna regla de la tienda:** los productos, el precio vigente (4.3), las existencias informativas (4.5) y los pedidos (4.8) son los de siempre, y los servicios siguen sin venderse aquí.

### 13.1 Qué se guarda y dónde

En `catalogs`, la fila de la tienda:

| Columna | Qué guarda |
|---|---|
| `designTemplate` | `TECNOLOGICA`, o vacía con las demás plantillas. |
| `brand` (JSONB, hasta 16 KB) | Lo que el dueño escribe en Apariencia. Vacía hasta que guarda. |
| `brandVersion` | Sube en cada guardado. Dos pestañas no se pisan: la segunda recibe `BRAND_VERSION_CONFLICT`. |

Con «Tecnología Pro», `template` guarda la equivalente de TECH: una versión anterior del código muestra esa y la tienda sigue arriba. Elegir otra plantilla vacía `designTemplate` y **conserva la marca** para volver a ella.

| Sección de `brand` | Campos | Cuándo la muestra la tienda |
|---|---|---|
| `colors` | Marca, resalte y fondo claro u oscuro | Siempre |
| `identity` | Nombre visible, parte del nombre en color y lema | Siempre. Sin nombre visible usa el de «Mi negocio» |
| `notice` | Texto de la barra de aviso | Encendida y con texto |
| `cover` | Título, parte en color, subtítulo, hasta 2 botones (productos, una categoría, ofertas o WhatsApp) e imagen | Encendida. Un botón sin destino (sin ofertas, categoría sin productos o sin WhatsApp) no sale |
| `benefits` | Hasta 4: icono de una lista, título y detalle | Encendida y con al menos uno |
| `phones` | Título de «¿Para qué celular buscas?» | Encendida y con compatibilidades en productos de la tienda |
| `bestSellers` | Título de «Lo más vendido» | Encendida y con ventas en los últimos 30 días |
| `service` | Tarjeta junto a la portada, bloque con hasta 4 servicios y mensaje de WhatsApp | Encendida y con servicio técnico: un servicio activo en Inventario, una orden o los ajustes del taller |
| `footer` | Encendido o apagado | Dirección, horario, redes y WhatsApp salen de «Mi negocio», sin copiarlos |

- **El logo es el de «Mi negocio».** No se guarda otro. El icono de la pestaña (`/c/<tienda>/icono`) se genera desde él; sin logo es la inicial del nombre con el color de marca.
- **La imagen de la portada es uno de los banners activos.** Mientras está en la portada no se repite abajo. Los demás banners siguen saliendo en su sitio.
- Los textos son planos: la tienda nunca interpreta HTML.
- «Tienda creada con Vitrinaya» y los enlaces legales salen siempre, aunque el pie esté apagado.
- Antes de guardar por primera vez, el editor propone textos que valen para cualquier tienda. No promete domicilios ni garantías: eso lo escribe el dueño.

**API** (sesión y dueño de la tienda): `GET /store/brand` y `PUT /store/brand` con `operationId`, `expectedVersion` y `brand`. Es idempotente. El recibo guarda solo la versión, nunca los textos. Una categoría o un banner de otra cuenta se rechaza (`BRAND_TARGET_INVALID`). La lectura pública añade `design` a la respuesta solo con «Tecnología Pro» y no incluye el texto de una sección que no se ve. El carrito y la ficha reciben solo los colores y el nombre.

**SEO y redes:** título «nombre | lema», descripción con el subtítulo de la portada, e imagen para compartir con el logo, el título, los colores y la foto de la portada.

**Privacidad:** son textos del negocio. El cierre de cuenta los borra de la fila de la tienda.

### 13.2 Colores

El servidor decide (`services/brand-colors.ts`) y el editor aplica las mismas reglas mientras se elige (`lib/store-brand.mjs`). Las dos se prueban con [los mismos casos](store-brand-color-cases.json).

- El formato es `#RRGGBB`.
- **El color del texto de un botón se calcula** (blanco o casi negro) para que tenga al menos 4,5:1. Si con blanco le falta muy poco, el relleno se oscurece lo justo: con `#2F6BFF` queda `#2F6AFC`.
- **Un color que no se vería se rechaza**: el de marca necesita 3:1 contra el fondo elegido y el de resalte 3:1 contra la portada, que siempre es oscura. La respuesta (`BRAND_COLOR_CONTRAST`) explica el motivo en español y trae el color más cercano que sirve; el editor lo ofrece con un botón.
- Los demás tonos (enlaces, degradado de la portada, insignias) se derivan de esos dos colores y se corrigen hasta leerse.
- Las 8 paletas de siempre son atajos que llenan los tres campos, junto a «Eléctrica», la de la maqueta.

### 13.3 «¿Para qué celular buscas?» y «Lo más vendido»

- **Lo más vendido:** hasta 4 productos visibles, por unidades vendidas y no devueltas en los últimos 30 días. Las cantidades **nunca salen del servidor**: la respuesta trae solo el orden.
- **Celulares:** los modelos con algún producto visible compatible, primero los de productos más vendidos. Se ven 6 y «Ver todos» abre el buscador, hasta 60.
- Qué productos sirven a cada modelo lo decide el servidor con la regla del inventario: «iPhone 15» no trae los forros del «iPhone 15 Pro».
- Las dos listas se calculan al leer; no se guardan.

### 13.4 Editor

Catálogo → **Apariencia** (antes «Diseño»). Al elegir «Tecnología Pro» aparece «Tu marca», un formulario por secciones. La vista previa, con marco de celular o de computador, cambia al escribir y muestra también lo que está apagado al encenderlo. **Nada se publica hasta «Guardar»**; «Descartar» vuelve a lo guardado.

Nombres visibles de las plantillas: `TECH` es «Tecnología clásica» y `TECNOLOGICA` es «Tecnología Pro». Los ID no cambian.

**Espacio reservado:** la tienda aparta desde el principio el sitio de la portada, los banners, las fotos de las tarjetas y las líneas que ocuparán el aviso, la portada y el bloque de servicio técnico con la letra definitiva (`lib/text-lines.mjs`). Así nada se mueve mientras carga: el CLS debe quedar por debajo de 0,05.

### 13.5 Diferencias con la maqueta

Capturas de la maqueta (izquierda) junto a la tienda (derecha): [1440 px](diseno/m-1-maqueta-y-tienda-1440.webp) y [375 px](diseno/m-1-maqueta-y-tienda-375.webp).

- «Todos los productos», con orden y páginas, va después del servicio técnico: la maqueta no muestra dónde está el resto.
- Sin etiqueta «Nuevo»: el inventario no guarda ese dato.
- Los textos de existencias, el precio tachado y el pie son un tono más oscuros o más claros que en la maqueta, para que se lean (4,5:1). Los puntos de color son los exactos.
- En celular quedan fijos el logo, el buscador y el carrito; las categorías no, para no tapar la pantalla.
- Las fotos con fondo blanco se funden con el fondo de la tarjeta. Un producto blanco toma un poco de ese tono.

### 13.6 Compatibilidad y pruebas

| Combinación | Qué pasa |
|---|---|
| Migración aplicada + API anterior | Igual que antes. |
| API nueva + panel anterior | Las tiendas no cambian. Una con «Tecnología Pro» se ve con TECH. |
| Panel nuevo + API anterior | Las tiendas no cambian. En lugar del editor sale el aviso «Tu marca» se está publicando, «Tu tienda sigue igual», y no se guarda nada (probado en navegador). |
| API nueva sin la migración | **Falla la tienda.** Por eso la migración va antes del push. |

Pruebas: `store-brand.test.ts`, `verify-store-brand-ui.mjs`, `test:store-brand-postgres`, `test:m-1-migration-postgres`, `test:store-brand-browser` y `measure:store-brand` ([pruebas](testing.md)). Despliegue: [runbook](despliegue-m-1.md).

**Fuera de M-1:** el nombre de la plataforma, la página de entrada (M-2), el dominio propio, los pagos en línea y editar las demás plantillas.
