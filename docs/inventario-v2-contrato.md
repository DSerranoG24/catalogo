# Contrato de Inventario v2 — borrador para aprobación

Fecha: 2026-11-30. Estado: **borrador del planificador**. Las decisiones de negocio están tomadas por el dueño (sección 1). Antes de cualquier migración, Claude Code hace el diagnóstico I-0 contra el código real; lo que contradiga este borrador se resuelve aquí antes de escribir esquema. Al aprobarse se copia al repo como `docs/inventory-v2-contract.md`.

Objetivo: que el inventario sea la **fuente única** de cada cosa que se vende (ficha, categoría, foto, precio, costo, stock, garantía) y quede listo para un negocio de celulares y accesorios: celulares por IMEI, accesorios por cantidad, forros con muchos diseños y precios por referencia, servicios sin stock, productos dañados y garantías.

## 1. Decisiones del dueño (2026-11-30)

| Tema | Decisión |
|---|---|
| Tipos de producto | Tres: **Por unidad** (IMEI/serial, celulares), **Por cantidad** (accesorios, repuestos), **Servicio** (sin stock). |
| Condición | Nuevo, Usado o Reacondicionado, visible en la ficha, el ticket y la tienda. Por defecto del planificador, aprobado en bloque. |
| Dañados | Estado **Averiado**: no se vende ni sale en la tienda. Tres salidas: **Reparar** (vuelve a disponible), **Enviar al proveedor**, **Dar de baja** (pérdida). |
| Garantías | (a) La que el negocio da al vender: con Inventario v2. (b) La del proveedor: con «Debo»/proveedores (F2c). |
| Variantes | Una referencia (p. ej. «Forro iPhone 13 Pro») tiene varias variantes (diseños, colores, capacidades), cada una con **su propio precio**, costo, stock, foto, SKU y código de barras. |
| Búsqueda | Encontrar rápido por modelo de celular («13 pro»), nombre, diseño, SKU, código de barras o IMEI. |
| Catálogo | Deja de controlar inventario: solo diseño, publicación, pedidos y reseñas. Productos, categorías, fotos, precios y stock vienen del inventario. |

## 2. Punto de partida (repo, 2026-11-30)

- `InventoryItem`: nombre, SKU (único por dueño), stock, stock mínimo, `dataVersion`/`stockVersion`, imágenes, publicaciones y `CompatibilitySet`. No tiene categoría, descripción, marca, tipo, condición ni código de barras.
- `ItemCommercialTerms`: precio de venta y costo de referencia por artículo, con versión.
- `InventoryMovement`: libro de stock (`IN`/`OUT`/`ADJUSTMENT`, delta, origen, lote, venta y rol de venta).
- Compatibilidades: diccionario de marcas y modelos por dueño (`DeviceBrand`, `DeviceModel` y sus nombres) y conjunto por artículo con estados PENDING/VERIFIED/REJECTED/WITHDRAWN.
- `SaleLine` guarda nombre, SKU, precio y costo al momento de la venta. `SaleReturnLine` separa revendible y dañado: hoy lo dañado no vuelve al stock y se pierde sin registro.
- Catálogo: `Product` tiene su propia categoría (por catálogo), marca, modelo, especificaciones, precio y stock. `InventoryPublication` une artículo, catálogo y producto, con `titleOverride`, `descriptionOverride` y `priceOverride`.
- Existe además `InventoryWorkbook`, la hoja de inventario tipo Excel. Su futuro se decide en I-0.

## 3. Modelo

### 3.1 Referencia (nuevo: `inventory_products`)
La ficha común a sus variantes:
- nombre base;
- tipo (`UNIT`, `QUANTITY`, `SERVICE`);
- categoría del dueño;
- marca (texto);
- descripción;
- garantía por defecto en días (0 = sin garantía);
- foto principal;
- compatibilidades;
- estado activo o archivado.

Un artículo vendible siempre pertenece a una referencia.

- La migración crea **una referencia por cada `InventoryItem` existente** (1:1), copiando el nombre. Nada cambia para el usuario hasta que agrupe.
- Las compatibilidades pasan a la referencia: todos los diseños de un forro encajan en los mismos modelos. I-0 propone cómo mover los `CompatibilitySet` existentes sin perder historial ni estados. Si mover es riesgoso, la referencia expone la unión de compatibilidades de sus variantes.

### 3.2 Variante = `InventoryItem` actual
El `InventoryItem` sigue siendo lo que se vende y se mueve: SKU, stock, movimientos, líneas de venta y publicaciones **no cambian de dueño**. Esto mantiene intactos Ventas, Cartera, lotes y publicaciones. Se añade:
- `productId` (referencia);
- atributos de variante: hasta 3 pares visibles, p. ej. Diseño = «Mármol negro», Color = «Azul», Capacidad = «128 GB»;
- condición (`NEW`, `USED`, `REFURBISHED`);
- código de barras (opcional, único por dueño);
- garantía propia (opcional; si falta, usa la de la referencia).

Precio y costo siguen en `ItemCommercialTerms` (por variante). Se añade una acción masiva: «cambiar precio a variantes seleccionadas» (p. ej. todos los forros de diseño premium a $35.000), que deja una nueva versión de términos por variante.

Nombre visible de la variante: nombre de la referencia + atributos, p. ej. «Forro iPhone 13 Pro · Mármol negro». Se guarda calculado para búsqueda y para la copia en la venta.

### 3.3 Categorías (nuevo: `inventory_categories`, F1e)
- Por dueño, con nombre único e icono opcional. Orden manual.
- El catálogo las hereda.
- La migración de las `Category` por catálogo existentes la propone I-0. Sigue abierta la decisión de F1e sobre si un catálogo puede ocultar u ordenar sus categorías.

### 3.4 Unidades con IMEI/serial (nuevo: `inventory_units`, tipo `UNIT`)
- Cada unidad tiene IMEI 1, IMEI 2 (opcional), serial (opcional), condición, costo de compra propio (opcional) y nota.
- El IMEI y el serial son únicos por dueño (IMEI: 15 dígitos con verificación Luhn, que avisa y no bloquea).
- Estado de la unidad: `AVAILABLE`, `SOLD`, `DAMAGED`, `IN_REPAIR`, `AT_SUPPLIER`, `WRITTEN_OFF`. Más adelante, `IN_SERVICE` para equipos del taller (F4).
- **Stock de una variante `UNIT` = número de unidades `AVAILABLE`.** Se mantiene en `InventoryItem.stock` con movimientos, como hoy, pero cada movimiento de una variante `UNIT` referencia su unidad.
- Toda transición de unidad crea un evento inmutable (de, a, motivo, venta u operación, actor).

### 3.5 Servicio (tipo `SERVICE`)
No tiene stock ni movimientos y no se marca agotado. Se vende en Vender con precio editable por línea. Lo usa Servicio técnico (mano de obra).

### 3.6 Existencias por estado (tipo `QUANTITY`)
`stock` sigue siendo **disponible**. Se añaden contadores derivados del libro:
- `damagedStock` (averiado);
- `atSupplierStock` (en proveedor).

Lo que está en reparación cuenta como averiado hasta que vuelve. La baja sale de averiado y no tiene contador.

## 4. Movimientos y transiciones

Libro único (`InventoryMovement`), con nuevos tipos o roles. Cada uno es idempotente con clave persistida y exige motivo de al menos 3 caracteres.

| Acción | Cantidad | Unidad (IMEI) |
|---|---|---|
| Marcar averiado | disponible → averiado | AVAILABLE → DAMAGED |
| Reparar | averiado → disponible | DAMAGED/IN_REPAIR → AVAILABLE |
| Enviar al proveedor | averiado → en proveedor | DAMAGED → AT_SUPPLIER |
| Vuelve del proveedor (reparado o reposición) | en proveedor → disponible | AT_SUPPLIER → AVAILABLE (reposición = unidad nueva con su IMEI; la anterior queda `WRITTEN_OFF` con motivo «reemplazada por el proveedor») |
| Proveedor no responde o rechaza | en proveedor → baja | AT_SUPPLIER → WRITTEN_OFF |
| Dar de baja | averiado → baja | DAMAGED → WRITTEN_OFF |
| Devolución de venta «dañada» (desde v2) | entra a averiado | SOLD → DAMAGED |

Reglas:
- La **pérdida** de una baja se valora con el costo de la unidad si lo tiene, o si no con el costo de referencia vigente. Se guarda en el movimiento como copia. Reportes la muestra como «Pérdidas por daños». Sin costo: «n bajas sin costo».
- Las devoluciones dañadas anteriores a v2 no se migran: quedan como están.
- «Enviar al proveedor» no exige proveedor registrado hasta F2c: es texto libre (nombre y nota). Con F2c se enlaza al proveedor y a su cuenta.
- Nada se borra. Un error se corrige con el movimiento contrario y su motivo.

## 5. Ventas, garantías y catálogo

### 5.1 Vender
- Buscar o escanear y agregar. Una referencia con varias variantes muestra sus variantes como chips (diseño, precio, stock) para elegir con un toque.
- Una variante `UNIT` **exige elegir la unidad**: escanear el IMEI o escogerlo de la lista de disponibles. El IMEI queda en la línea de la venta (nueva tabla `sale_line_units`) y la unidad pasa a `SOLD` al confirmar. Si la venta se cancela, vuelve a `AVAILABLE`. Si se devuelve, va a `AVAILABLE` o `DAMAGED` según se marque.
- Un servicio se agrega con su precio, editable.
- La línea de venta guarda además, como copia: tipo, condición, atributos de la variante y **fecha de fin de garantía**.

### 5.2 Garantía que da el negocio (a)
- Días de garantía: los de la variante, o si no los de la referencia. Cuentan **desde la entrega**. Si la venta no se ha entregado, la garantía no ha empezado.
- El fin de garantía queda en la línea de venta como copia: cambiar después la garantía del producto no altera lo ya vendido.
- Se ve en el detalle de la venta y en el recibo (F5b), y se consulta buscando el IMEI o la venta: «En garantía hasta 30/05/2027» o «Garantía vencida».
- **Reclamo de garantía** desde el detalle de la venta, por línea y dentro del plazo (fuera de plazo pide confirmación con motivo):
  - **Cambio**: el producto devuelto entra a averiado (o la unidad pasa a `DAMAGED`) y se entrega otro igual sin cobrar. Es un movimiento de cambio enlazado al reclamo, no una venta nueva. El nuevo IMEI queda en el reclamo y hereda el fin de garantía original.
  - **Enviar a servicio técnico**: disponible cuando exista F4. Abre una orden marcada «garantía» (sin cobro de mano de obra).
  - **Rechazar** (p. ej. daño por mal uso): queda registrado con motivo.
- Tabla nueva `warranty_claims` con estado (`OPEN`, `EXCHANGED`, `IN_SERVICE`, `REJECTED`, `CLOSED`), idempotente e inmutable en su historial.

### 5.3 Catálogo
- Publicar se hace por referencia. La tienda muestra la referencia con selector de variantes (diseño y precio de cada una).
- Una variante sin stock muestra «Agotado» y se puede seguir pidiendo, según la decisión vigente. Las averiadas no cuentan. Un servicio puede publicarse sin stock.
- Catálogo deja de editar nombre, categoría, descripción, precio, stock y fotos. Se quedan diseño, plantillas, banners, orden y visibilidad, destacados, pedidos y reseñas. La decisión sobre `priceOverride` y `descriptionOverride` queda abierta (F1e). Recomendación: retirar las sobrescrituras para tener una sola verdad.
- Esto llega con la fase de Catálogo (R6 + F1f), no con Inventario v2. Hasta entonces la publicación sigue por variante, como hoy.

## 6. Búsqueda rápida

Una sola caja, usada igual en Inventario, Vender y Servicio técnico:
- Busca en nombre de la referencia, atributos de la variante, marca, SKU, código de barras, IMEI y serial, y en **nombres y alias de los modelos compatibles** («13 pro», «iphone13pro», «A54»).
- Normaliza: sin tildes, sin mayúsculas, espacios y guiones opcionales («13pro» = «13 pro»).
- Coincidencia exacta de código de barras, IMEI o SKU: va directo a esa variante o unidad. En Vender se agrega al ticket.
- Resultados agrupados por referencia, con sus variantes en chips (precio, disponible y averiado). Orden: coincidencia exacta, luego por relevancia, luego disponibles primero.
- Filtros: categoría, tipo, condición, «compatible con» (modelo), «con stock», «averiados», «stock bajo».
- Rendimiento: menos de 300 ms con 10.000 variantes por cuenta. I-0 mide y propone índices (p. ej. `pg_trgm` sobre un texto de búsqueda precalculado). No añadir extensiones sin aprobación.

## 7. Privacidad y aislamiento
- Toda tabla nueva lleva `ownerId` y FK compuestas `(id, ownerId)`, como las de compatibilidades.
- IMEI, serial y costos son privados: no se muestran en la tienda pública ni en pedidos.
- La unicidad de IMEI es por dueño: dos negocios pueden tener el mismo IMEI (equipo revendido). Nunca se revela que existe en otra cuenta.

## 8. Casos límite
- Convertir una variante `QUANTITY` con stock a `UNIT` exige registrar tantos IMEI como stock. Si no, se rechaza. Convertir a `SERVICE` exige stock 0.
- Un IMEI repetido en la cuenta se rechaza y muestra a qué variante pertenece.
- Vender una unidad que otra venta acaba de tomar: bloqueo y `UNIT_NOT_AVAILABLE`. Se elige otra.
- Una referencia archivada con stock avisa y no se archiva hasta que el stock (disponible, averiado y en proveedor) sea 0.
- Lotes, importación y exportación (INV1) siguen funcionando para `QUANTITY`. Para `UNIT` se agrega un perfil de importación de IMEI aparte, en una fase posterior.
- Pedidos del catálogo que piden una variante `UNIT`: la unidad se elige al convertir o al entregar, nunca en el pedido.

## 9. Fases (cada una desplegable con API y frontend publicados a la vez)

| Fase | Contenido | Depende de |
|---|---|---|
| I-0 | Diagnóstico sin código: inventario actual, hoja (`InventoryWorkbook`), lotes e INV1, compatibilidades, publicaciones, categorías del catálogo, búsqueda; mapa de consumidores; propuesta de migración y de índices; contradicciones con este borrador | — |
| I-1 | Esquema aditivo: referencias (1:1), categorías del dueño, tipo, condición, atributos, código de barras, garantía en días; relleno sin cambiar comportamiento | I-0 aprobado |
| I-2 | API de referencias, variantes, categorías y búsqueda; precio masivo | I-1 |
| I-3 | Interfaz de Inventario nueva (R5): lista agrupada, ficha lateral, variantes, búsqueda, escaneo (F1d) | I-2 + maqueta R5 |
| I-4 | Averiados para `QUANTITY`: movimientos, contadores, devoluciones dañadas que entran a averiado, pérdidas | I-2 |
| I-5 | Unidades con IMEI: esquema, alta y escaneo, venta con elección de unidad, cancelación y devolución | I-2, Cartera F2 terminada |
| I-6 | Garantías: copia en la línea de venta, consulta y reclamo con cambio o rechazo | I-4, I-5 |
| I-7 | Vender con chips de variantes, categorías y escáner | I-3 |

Catálogo (R6 + F1f) va después de I-3. Servicio técnico (F4) después de I-6.

## 10. Criterios de salida
- Ninguna lectura ni escritura cruza cuentas (pruebas con dos dueños en PostgreSQL desechable).
- Ventas, Cartera, lotes y publicaciones existentes siguen igual tras I-1 (mismas pruebas en verde).
- Stock de cada variante = suma del libro. Para `UNIT` = unidades `AVAILABLE`, comprobado en las pruebas.
- Una baja registra la pérdida con su costo copiado. Un reclamo nunca crea una venta ni mueve dinero.
- La búsqueda encuentra por modelo compatible, atributo, SKU, código de barras e IMEI, dentro del tiempo acordado.

## 11. Preguntas abiertas
1. Garantía por defecto al crear un producto: ¿cuántos días para nuevo, usado y accesorios? Propuesta: 180 días nuevo, 30 usado o reacondicionado, 0 accesorios. Editable por producto.
2. F1e: migración de las categorías actuales de cada catálogo, y si el catálogo puede ocultarlas u ordenarlas.
3. F1e: retirar `priceOverride` y `descriptionOverride` (recomendado) o conservarlos.
