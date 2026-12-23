# Contrato de Inventario v2

Fecha: 2026-11-30 (v2, tras el diagnóstico I-0), revisado 2026-12-01 con las correcciones del planificador. Estado: **listo para aprobar**. Todas las decisiones de negocio están cerradas (sección 1) y las contradicciones técnicas del diagnóstico `docs/inventory-v2-diagnosis.md` quedan resueltas (sección 1.2). En el repo: `docs/inventory-v2-contract.md` (rama `i-0`), que sustituye al borrador `docs/inventario-v2-contrato.md`. **I-1 implementada el 2026-12-01** en la rama `i-1`, sin publicar (sección 9.1). **I-5a implementada el 2026-12-03** en la rama `i-5a` (sección 9.5).

Objetivo: que el inventario sea la **fuente única** de cada cosa que se vende (ficha, categoría, foto, precio, oferta, costo, stock, garantía) y quede listo para un negocio de celulares y accesorios: celulares por IMEI, accesorios por cantidad, forros con muchos diseños y precios por referencia, servicios sin stock, productos dañados y garantías. Principio del dueño: «lo más centrado posible para que no haya desorden».

## 1. Decisiones

### 1.1 Del dueño (2026-11-30)

| Tema | Decisión |
|---|---|
| Tipos de producto | Tres: **Por unidad** (IMEI/serial, celulares), **Por cantidad** (accesorios, repuestos), **Servicio** (sin stock). |
| Condición | Nuevo, Usado o Reacondicionado, visible en la ficha, el ticket y la tienda. |
| Dañados | Estado **Averiado**: no se vende ni sale en la tienda. Tres salidas: **Reparar** (vuelve a disponible), **Enviar al proveedor**, **Dar de baja** (pérdida). |
| Garantías | (a) La que el negocio da al vender: con Inventario v2. (b) La del proveedor: con «Debo»/proveedores (F2c). |
| Garantía por defecto | Es de la **variante**. Al crear una variante se rellena según su tipo y condición: **`UNIT` nueva 180 días, `UNIT` usada o reacondicionada 30, `QUANTITY` y `SERVICE` 0**. Editable. La referencia no tiene garantía propia. Las variantes existentes migran con 0. |
| Variantes | Una referencia (p. ej. «Forro iPhone 13 Pro») tiene varias variantes (diseños, colores, capacidades), cada una con **su propio precio**, costo, stock, foto, SKU y código de barras. |
| Búsqueda | Encontrar rápido por modelo de celular («13 pro»), nombre, diseño, SKU, código de barras o IMEI. |
| Categorías | Del dueño, en el inventario. El catálogo puede **ocultarlas y ordenarlas libremente** (solo presentación; no crea ni renombra). |
| Sobrescrituras en la tienda | **Se quitan** las de nombre, descripción y precio. Todo sale del inventario. Siguen intactas hasta la fase de Catálogo (también durante I-2). |
| Precio de los servicios | **Precio de lista en el inventario, editable en Vender solo para servicios.** Queda registrado el precio de lista y el cobrado. Los productos siguen con precio fijo y descuento. |
| Ofertas | **Pasan al inventario, por variante** (precio de oferta con inicio y fin). Se activan en la **fase de Catálogo**, al mismo tiempo en Vender y en la tienda; desde entonces una oferta vigente aplica igual en las dos. |
| Hoja de inventario tipo Excel | **Se convierte en la vía de importar y exportar** (descargar en Excel, editar, subir con vista previa). Se deja de editar en la cuadrícula. Exportar descarga el inventario actual; la instantánea antigua no se ofrece para descargar. |
| Catálogo | Solo tienda: diseño, publicación, orden y visibilidad, pedidos y reseñas. |

### 1.2 Técnicas del planificador, tras I-0 (2026-11-30)

| # | Contradicción del diagnóstico | Resolución |
|---|---|---|
| 1 | El libro de movimientos solo registra stock disponible; un traslado averiado → proveedor no cabe | Se añade al libro un **cubo** (`AVAILABLE`, `DAMAGED`, `AT_SUPPLIER`) y un tipo **`TRANSFER`** entre cubos. Aditivo: los movimientos existentes quedan en `AVAILABLE`. Un `TRANSFER` son dos filas enlazadas por un mismo `transferId` (salida del cubo de origen y entrada al de destino); las CHECK de `type` y de saldos se sustituyen con esa regla (ver 4). |
| 2 | El stock se descuenta al confirmar, no al entregar | **La unidad con IMEI se elige al confirmar.** «Confirmar, entregar después» aparta ese equipo exacto. La conversión de un pedido con una variante `UNIT` pide el IMEI en el diálogo de conversión. |
| 3 | Precio editable vs. «precios calculados en el servidor» | Excepción aprobada por el dueño (1a), **solo para líneas de servicio**: el cliente envía el precio cobrado; el servidor valida entero ≥ 0 y ≤ 1e12, guarda el precio de lista copiado y el cobrado. |
| 4 | Confirmar bloquea artículos, comprueba stock y escribe movimientos | Las líneas de servicio **se saltan** bloqueo de stock, comprobación y movimientos. |
| 5 | El fin de garantía solo se conoce al entregar y las líneas no se reescriben | Tabla aparte **`sale_line_warranties`**, escrita en la misma transacción de la entrega (una fila por línea o por unidad). |
| 6 | Las ofertas del catálogo son precio | Resuelto por el dueño (2a): pasan al inventario y se activan en la fase de Catálogo, a la vez en Vender y en la tienda. I-2 no aplica ofertas. Ver 3.2 y 5.3. |
| 7 | Entre la migración y el push, la API vieja crea artículos sin referencia | **Trigger** que crea la referencia 1:1 al insertar un artículo sin `productId`. |
| — | Mover compatibilidades | **No se mueven.** Con referencias 1:1 no hace falta. Al agrupar variantes (I-3) se crea el conjunto de la referencia copiando las compatibilidades con eventos `COPIED_FROM`; los conjuntos anteriores quedan retirados como historial. |
| — | Productos que solo existen en el catálogo | Siguen funcionando. En la fase de Catálogo, un asistente los lista y los pasa al inventario con un clic. |
| — | `Product.price` es `INT` (tope $2.147.483.647) | Se corrige en la fase de Catálogo, cuando la tienda lea el precio del inventario (`BigInt`). |
| — | La tienda nunca tuvo una sola fuente (nombre y descripción copiados al publicar, categoría del catálogo) | Se corrige en la fase de Catálogo: la tienda lee del inventario. |

## 2. Punto de partida (repo, 2026-11-30)

- `InventoryItem`: nombre, SKU (único por dueño), stock, stock mínimo, `dataVersion`/`stockVersion`, imágenes, publicaciones y `CompatibilitySet`. No tiene categoría, descripción, marca, tipo, condición ni código de barras.
- `ItemCommercialTerms`: precio de venta y costo de referencia por artículo, con versión.
- `InventoryMovement`: libro de stock disponible (`IN`/`OUT`/`ADJUSTMENT`, delta, origen, lote, venta y rol de venta), con CHECK que cuadran cada fila.
- Compatibilidades: diccionario de marcas y modelos por dueño y conjunto por artículo (`kind` e `inventoryItemId` congelados en la base de datos), con estados PENDING/VERIFIED/REJECTED/WITHDRAWN.
- `SaleLine` guarda nombre, SKU, precio y costo al momento de la venta. `SaleReturnLine` separa revendible y dañado: hoy lo dañado no vuelve al stock y queda en `SaleReturnLine.damagedQuantity`, sin movimiento de inventario.
- Catálogo: `Product` tiene su propia categoría, marca, modelo, especificaciones, precio (`INT`), oferta (`salePrice`, fechas) y stock. `InventoryPublication` une artículo, catálogo y producto, con sobrescrituras de título, descripción y precio.
- `InventoryWorkbook`: hoja tipo Excel guardada como instantánea por dueño.
- Búsqueda actual: rápida (1,3 ms con 10.000 variantes) pero no encuentra «13pro», «iphone13pro» ni «marmol».

## 3. Modelo

### 3.1 Referencia (nuevo: `inventory_products`)
La ficha común a sus variantes:
- nombre base;
- tipo (`UNIT`, `QUANTITY`, `SERVICE`);
- categoría del dueño;
- marca (texto);
- descripción;
- foto principal;
- estado activo o archivado.

Un artículo vendible siempre pertenece a una referencia.

- La migración crea **una referencia por cada `InventoryItem` existente** (1:1), copiando el nombre. Un trigger crea la referencia 1:1 de cualquier artículo nuevo que llegue sin ella.
- Compatibilidades: ver 1.2.

### 3.2 Variante = `InventoryItem` actual
El `InventoryItem` sigue siendo lo que se vende y se mueve: SKU, stock, movimientos, líneas de venta y publicaciones **no cambian de dueño**. Se añade:
- `productId` (referencia);
- atributos de variante: hasta 3 pares visibles, p. ej. Diseño = «Mármol negro», Color = «Azul», Capacidad = «128 GB»;
- condición (`NEW`, `USED`, `REFURBISHED`);
- código de barras (opcional, único por dueño);
- garantía en días: al crear la variante se rellena según su tipo y condición (`UNIT` nueva 180, `UNIT` usada o reacondicionada 30, `QUANTITY` y `SERVICE` 0); editable. La referencia no tiene garantía propia. Las variantes existentes migran con 0, para no inventar garantías en lo ya cargado;
- clave de búsqueda precalculada (ver 6).

Precio, costo y **oferta** viven en `ItemCommercialTerms` (por variante, versionado):
- precio de venta y costo de referencia (ya existen);
- **precio de oferta, inicio y fin** (nuevos, opcionales). La oferta es menor que el precio y sus fechas son coherentes (CHECK). Estas columnas se crean en la **fase de Catálogo**, no en I-1.
- **Precio vigente** = precio de oferta si hoy (hora de Bogotá) está dentro del rango; si no, el precio de venta. Lo calcula el servidor, igual para Vender y la tienda. Hasta la fase de Catálogo, el precio vigente es el precio de venta.

Acción masiva: «cambiar precio a variantes seleccionadas» (p. ej. todos los forros premium a $35.000) desde I-2; desde la fase de Catálogo, también la oferta (p. ej. 20 % menos hasta el domingo). Deja una nueva versión de términos por variante.

Nombre visible de la variante: nombre de la referencia + atributos, p. ej. «Forro iPhone 13 Pro · Mármol negro». Se guarda calculado para búsqueda y para la copia en la venta.

### 3.3 Categorías (nuevo: `inventory_categories`)
- Por dueño, con nombre único e icono opcional. Orden manual.
- La tienda las hereda. El catálogo guarda solo su presentación: orden y visibilidad propios por catálogo.
- La migración de las `Category` por catálogo existentes sigue la propuesta de I-0: unir nombres iguales y conservar el orden actual como orden de presentación.

### 3.4 Unidades con IMEI/serial (nuevo: `inventory_units`, tipo `UNIT`)
- Cada unidad tiene IMEI 1, IMEI 2 (opcional), serial (opcional), condición, costo de compra propio (opcional) y nota.
- El IMEI y el serial son únicos por dueño (IMEI: 15 dígitos con verificación Luhn, que avisa y no bloquea).
- Estado de la unidad: `AVAILABLE`, `RESERVED` (apartada en una venta confirmada sin entregar), `SOLD`, `DAMAGED`, `IN_REPAIR`, `AT_SUPPLIER`, `WRITTEN_OFF` e `IN_SERVICE` (desde F4-6): un equipo **vendido** que está en el taller por garantía. Sigue siendo del cliente y no cuenta en existencias ni en averiados. Vuelve a `SOLD` al terminar la orden, o pasa a `DAMAGED` si se cambia.
- **Stock disponible de una variante `UNIT` = unidades `AVAILABLE`.** Se mantiene en `InventoryItem.stock` con movimientos, como hoy, y cada movimiento de una variante `UNIT` referencia su unidad.
- Toda transición de unidad crea un evento inmutable (de, a, motivo, venta u operación, actor).

### 3.5 Servicio (tipo `SERVICE`)
> **Retirado en F4-7 (D12):** ya no se crea en la API, el alta rápida ni el Excel (409 `SERVICE_KIND_RETIRED`, «Los servicios se registran en Servicio técnico.») y Vender no lo muestra; un servicio se cobra como «Servicio rápido» ([contrato de Servicio técnico, 23](service-contract.md#23-f4-7-servicio-rápido-en-vender-y-cierre-de-f4)). Los que existan se leen y se archivan; las ventas antiguas no cambian. Lo que sigue describe I-7.
- Sin stock, sin movimientos, nunca agotado.
- Tiene **precio de lista** en sus términos comerciales. En Vender el precio de la línea es editable (1.2 #3): la línea guarda el precio de lista copiado y el cobrado. El descuento sigue funcionando igual.
- Al confirmar, la línea de servicio se salta bloqueo de stock, comprobación y movimientos.
- Lo usa Servicio técnico (mano de obra).

### 3.6 Existencias por cubo (tipo `QUANTITY`)
- `stock` sigue siendo el cubo **disponible**.
- El libro añade los cubos **averiado** y **en proveedor**. Sus saldos se calculan del libro y se guardan como contadores (`damagedStock`, `atSupplierStock`) que el servicio mantiene en la misma transacción, comprobados en las pruebas igual que `stock`.
- Lo que está en reparación cuenta como averiado hasta que vuelve. La baja sale de averiado y no tiene cubo.
- El trigger `inventory_versions` sube `stockVersion` cuando cambia cualquiera de los tres contadores (`stock`, `damagedStock`, `atSupplierStock`).

## 4. Movimientos y transiciones

Libro único (`InventoryMovement`) con cubo y tipo `TRANSFER`. Cada operación es idempotente con clave persistida y exige motivo de al menos 3 caracteres.

Registro de un `TRANSFER`: **dos filas enlazadas por un mismo `transferId`**, una de salida del cubo de origen y otra de entrada al cubo de destino. En cada fila, `previousStock` y `resultingStock` son el saldo de **su** cubo. Las CHECK actuales de `type` y de saldos se sustituyen por CHECK que aplican esta regla (cada fila cuadra contra su cubo; un `TRANSFER` exige `transferId`).

| Acción | Cantidad (cubos) | Unidad (IMEI) |
|---|---|---|
| Marcar averiado | TRANSFER disponible → averiado | AVAILABLE → DAMAGED |
| Reparar | TRANSFER averiado → disponible | DAMAGED/IN_REPAIR → AVAILABLE |
| Enviar al proveedor | TRANSFER averiado → en proveedor | DAMAGED → AT_SUPPLIER |
| Vuelve del proveedor (reparado o reposición) | TRANSFER en proveedor → disponible | AT_SUPPLIER → AVAILABLE (reposición = unidad nueva con su IMEI; la anterior queda `WRITTEN_OFF` con motivo «reemplazada por el proveedor») |
| Devolver al proveedor (F2c-7, con crédito o reembolso) | OUT de disponible o en proveedor, origen `SUPPLIER_RETURN` ([9.25](#925-f2c-7-devolver-al-proveedor)) | AVAILABLE o AT_SUPPLIER → WRITTEN_OFF; al revertir, vuelve donde estaba |
| Proveedor no responde o rechaza | OUT del cubo en proveedor (baja) | AT_SUPPLIER → WRITTEN_OFF |
| Dar de baja | OUT del cubo averiado (baja) | DAMAGED → WRITTEN_OFF |
| Devolución de venta «dañada» (desde v2) | IN al cubo averiado | SOLD → DAMAGED |

Reglas:
- La **pérdida** de una baja se valora con el costo de la unidad si lo tiene, o si no con el costo de referencia vigente. Se guarda en el movimiento como copia. Reportes la muestra como «Pérdidas por daños». Sin costo: «n bajas sin costo».
- Las devoluciones dañadas anteriores a v2 no se migran.
- «Enviar al proveedor» no exige proveedor registrado hasta F2c: es texto libre (nombre y nota). Desde F2c-7 se puede elegir uno registrado (`supplierId`; el nombre se copia), y sigue siendo opcional.
- Nada se borra. Un error se corrige con el movimiento contrario y su motivo.

## 5. Ventas, garantías y catálogo

### 5.1 Vender
- Buscar o escanear y agregar. Una referencia con varias variantes muestra sus variantes como chips (diseño, precio vigente, stock) para elegir con un toque. Desde la fase de Catálogo, una oferta vigente se ve tachando el precio normal.
- Precio de la línea = precio vigente de la variante al agregarla; el servidor lo comprueba al confirmar (ver 8). La línea guarda como copia el precio normal, la oferta aplicada (si hubo, desde la fase de Catálogo) y el precio cobrado.
- Una variante `UNIT` **exige elegir la unidad al confirmar** (escanear el IMEI o escogerlo de las disponibles). El IMEI queda en `sale_line_units`. Al confirmar la unidad pasa a `RESERVED` o, si se entrega en el mismo paso, a `SOLD`; al entregar, `SOLD`; si se cancela, vuelve a `AVAILABLE`; si se devuelve, a `AVAILABLE` o `DAMAGED` según se marque.
- Un servicio se agrega con su precio de lista, editable.
- La línea guarda además, como copia: tipo, condición y atributos de la variante.

### 5.2 Garantía que da el negocio (a)
- Días de garantía: los de la variante. Cuentan **desde la entrega**.
- Al entregar se escribe `sale_line_warranties` (fin de garantía por línea o por unidad). Cambiar después la garantía de la variante no altera lo ya vendido.
- Se ve en el detalle de la venta y en el recibo (F5b), y se consulta buscando el IMEI o la venta: «En garantía hasta 30/05/2027» o «Garantía vencida».
- **Reclamo de garantía** desde el detalle de la venta, por línea y dentro del plazo (fuera de plazo pide confirmación con motivo):
  - **Cambio**: el producto devuelto entra a averiado (o la unidad pasa a `DAMAGED`) y se entrega otro igual sin cobrar. Es un movimiento de cambio enlazado al reclamo, no una venta nueva. El nuevo IMEI hereda el fin de garantía original.
  - **Enviar a servicio técnico** (F4-6): abre una orden de garantía, sin cobro, y el reclamo se resuelve al terminarla ([contrato de Servicio técnico, 22.4](service-contract.md#224-garantía-de-un-producto-vendido)).
  - **Rechazar** (p. ej. daño por mal uso): queda registrado con motivo.
- Tabla `warranty_claims` con estado (`OPEN`, `EXCHANGED`, `IN_SERVICE`, `REJECTED`, `CLOSED`), idempotente e inmutable en su historial.

### 5.3 Catálogo (llega con la fase de Catálogo, R6 + F1f)
- Publicar por referencia. La tienda muestra la referencia con selector de variantes y el precio vigente de cada una (con la oferta del inventario).
- Una variante sin stock muestra «Agotado» y se puede seguir pidiendo. Las averiadas no cuentan. **Los servicios no se publican en la tienda** (decisión del dueño, 07/12/2026; corrige el texto anterior).
- Nombre, descripción, precio, oferta, categoría, fotos y stock salen **solo** del inventario. Se retiran las sobrescrituras de título, descripción y precio, y la oferta del catálogo (`salePrice` y fechas).
- Plan de retiro (en la fase de Catálogo): antes de retirar, la app muestra al dueño la lista de productos cuyo nombre, descripción, precio u oferta en la tienda difieren del inventario, y le deja elegir por producto cuál conservar. Lo elegido pasa al inventario. Las ofertas vigentes del catálogo se copian a la variante enlazada.
- El catálogo conserva: diseño, plantillas, banners, orden y visibilidad de categorías y productos, destacados, pedidos y reseñas.
- Hasta esa fase (incluida I-2), la tienda sigue como hoy: publicación por variante, sobrescrituras intactas y su propia oferta. Las ofertas del inventario se crean y se activan en esta fase, al mismo tiempo en Vender y en la tienda; I-2 no aplica ofertas.

### 5.4 Importar y exportar (antes «la hoja»)

> Implementado en I-11 con el formato y las reglas de [9.19](#919-i-11-implementada-importar--exportar-excel-se-retira-la-hoja), que prevalecen sobre lo que sigue.
- La edición en cuadrícula se retira de la interfaz en I-3.
- Exportar descarga el inventario en Excel (referencias, variantes, precios, ofertas desde la fase de Catálogo, stock por cubo, categorías). Importar usa el flujo de vista previa y confirmación que ya existe para lotes (INV1), ampliado con las columnas nuevas en una versión nueva del perfil.
- La tabla `InventoryWorkbook` no se borra: se conserva como historial. No se ofrece descargar la instantánea antigua (es JSON del editor, no Excel); exportar descarga el inventario actual.

## 6. Búsqueda rápida

Una sola caja, usada igual en Inventario, Vender y Servicio técnico:
- Busca sobre una **clave compacta precalculada** por variante: nombre de la referencia, atributos, marca, SKU, código de barras, y nombres y alias de los modelos compatibles; más IMEI y serial de sus unidades. Sin tildes, sin mayúsculas, sin espacios ni guiones («13pro» = «13 pro» = «iphone13pro»).
- La clave se recalcula en la misma transacción que cambia cualquiera de sus partes.
- Coincidencia exacta de código de barras, IMEI o SKU: va directo a esa variante o unidad. En Vender se agrega al ticket.
- Resultados agrupados por referencia, con sus variantes en chips (precio vigente, disponible y averiado). Orden: coincidencia exacta, luego relevancia, luego disponibles primero.
- Filtros: categoría, tipo, condición, «compatible con» (modelo), «con stock», «en oferta» (desde la fase de Catálogo), «averiados», «stock bajo».
- Rendimiento medido en I-0: 0,3 ms la página y 7,8 ms el conteo con 10.000 variantes. Sin índice nuevo. `pg_trgm` solo si una cuenta supera unas 100.000 variantes (con aprobación).

## 7. Privacidad y aislamiento
- Toda tabla nueva lleva `ownerId` y FK compuestas `(id, ownerId)`.
- Movimientos y unidades: `inventory_movements` no tiene columna de dueño (se deriva del artículo). Para enlazar un movimiento con su unidad sin cruzar cuentas, FK compuesta `(unitId, itemId)` → `inventory_units(id, itemId)`, con la unidad atada a su artículo y dueño por `(itemId, ownerId)` (diagnóstico 3.10).
- IMEI, serial y costos son privados: no se muestran en la tienda pública ni en pedidos.
- La unicidad de IMEI es por dueño. Nunca se revela que existe en otra cuenta.
- Pruebas siempre contra PostgreSQL local desechable, con la guarda de T-1.

## 8. Casos límite
- Convertir una variante `QUANTITY` con stock a `UNIT` exige registrar tantos IMEI como stock. Si no, se rechaza. Convertir a `SERVICE` exige stock 0 en todos los cubos.
- Un IMEI repetido en la cuenta se rechaza y muestra a qué variante pertenece.
- Vender una unidad que otra venta acaba de tomar: bloqueo y `UNIT_NOT_AVAILABLE`. Se elige otra.
- Precio que cambia entre agregar al ticket y confirmar: se conserva el comportamiento actual, la confirmación se **rechaza con 409 `PRICE_CHANGED`** y Vender recarga el precio. Desde C-3, la comprobación al confirmar compara el **precio vigente calculado**, no solo la versión de los términos: una oferta que empieza o vence en medio también da `PRICE_CHANGED`.
- Una referencia archivada con stock avisa y no se archiva hasta que todos sus cubos estén en 0.
- Importar con perfil viejo (INV1) sigue funcionando para `QUANTITY`. Para `UNIT` se agrega un perfil de importación de IMEI aparte, en una fase posterior.
- Pedidos del catálogo con una variante `UNIT`: el IMEI se elige al convertir el pedido (que confirma la venta).

## 9. Fases (cada una desplegable con API y frontend publicados a la vez)

| Fase | Contenido | Depende de |
|---|---|---|
| I-0 | Diagnóstico | Hecho 2026-11-30 (`a5b9638`, rama `i-0`; tras el rebase sobre `main`, `b32cdc9`) |
| I-1 | Esquema aditivo: referencias 1:1 + trigger, categorías del dueño, tipo, condición, atributos, código de barras, garantía en días por variante, clave de búsqueda (sin columnas de oferta); relleno sin cambiar comportamiento. Antes: arreglar `test:inventory-postgres` (datos previos con SQL explícito) | **Implementada 2026-12-01** en la rama `i-1` (sin publicar; migración `20261201100000_inventory_v2_base` no aplicada; [runbook](despliegue-i-1.md)). Ver 9.1 |
| I-2 | API de referencias, variantes, categorías, búsqueda y precio masivo. No aplica ofertas; las sobrescrituras de la tienda siguen intactas | I-1. **Implementada 2026-12-02** en la rama `i-2`, sin migración (sección 9.2) |
| I-3 | Interfaz de Inventario nueva (R5): lista agrupada, ficha lateral, variantes, búsqueda, escaneo; retiro de la cuadrícula y exportar/importar | I-2 + maqueta R5. **Implementada 2026-12-02** en la rama `i-3` (sección 9.3) |
| I-4 | Cubos y `TRANSFER` (dos filas por `transferId`) en el libro, contadores con `stockVersion`; averiados para `QUANTITY`; devoluciones dañadas que entran a averiado; pérdidas | I-2. **Implementada 2026-12-02** en la rama `i-4`; migración `20261202100000_inventory_damaged_buckets` no aplicada ([runbook](despliegue-i-4.md)). Ver 9.4 |
| I-5 | Unidades con IMEI: alta y escaneo, elección al confirmar (Vender y conversión de pedidos), reserva, cancelación y devolución | I-2, Cartera F2 terminada. **I-5a (esquema y API) implementada 2026-12-03** en la rama `i-5a`; migración `20261203100000_inventory_units` no aplicada ([runbook](despliegue-i-5a.md)). Ver 9.5. **I-5b (interfaz) implementada 2026-12-03** en la rama `i-5b`, sin migración (9.6) |
| I-6 | Garantías: `sale_line_warranties` al entregar, consulta y reclamo con cambio o rechazo | I-4, I-5. **Implementada 2026-12-04** en la rama `i-6`; migración `20261204100000_warranties` no aplicada ([runbook](despliegue-i-6.md)). Ver 9.7 |
| I-7 | Vender con chips de variantes, categorías, escáner y servicios con precio editable | I-3. **Implementada 2026-12-03** en la rama `i-7`; migración `20261205100000_service_lines` no aplicada ([runbook](despliegue-i-7.md)). Ver 9.8 |

### 9.1 I-1 implementada (esquema base)

- **Referencias:** `inventory_products` (dueño, nombre, tipo `UNIT`/`QUANTITY`/`SERVICE`, categoría opcional, marca, descripción, foto principal opcional, `ACTIVE`/`ARCHIVED` con su fecha, versión). El relleno crea una referencia `QUANTITY` activa por artículo, **con el mismo id** que el artículo y su nombre. Un artículo dado de alta sin `productId` (API publicada) recibe su referencia 1:1 por trigger. Mientras la referencia tenga una sola variante sin atributos, renombrar el artículo renombra la referencia.
- **Categorías:** `inventory_categories` (nombre único por dueño sin distinguir mayúsculas ni espacios de los extremos, icono opcional, orden). Se crean vacías; no se copian las del catálogo.
- **Variante** (`inventory_items`): `productId` obligatorio, hasta tres pares atributo/valor completos y en orden, `condition` (`NEW` por defecto; también `USED`, `REFURBISHED`), `barcode` (ASCII imprimible sin espacios, hasta 64, único por dueño), `warrantyDays` (0 a 3650) y `searchKey`. Los cambios de atributos, condición, código de barras y garantía suben `dataVersion`.
- **Aislamiento:** FKs compuestas `(id, dueño)` hacia referencia y categoría con `RESTRICT`; la foto principal debe ser una imagen de un artículo del mismo dueño; id y dueño de una referencia no cambian.
- **Clave de búsqueda:** partes normalizadas (sin tildes, minúsculas, solo `a-z0-9`), únicas y ordenadas, separadas por `|` y con `|` en los extremos: nombre y SKU del artículo, código de barras, valores de atributos, nombre y marca de la referencia, y nombres y alias de los modelos compatibles (`PENDING` o `VERIFIED`, con conjunto, modelo y nombre sin retirar). Se mantiene **por triggers** en la misma transacción: al dar de alta o cambiar nombre, SKU, código de barras, atributos o referencia del artículo; al cambiar nombre o marca de la referencia; y al cambiar compatibilidades, conjuntos, modelos o sus nombres. Así cubre la API publicada, los lotes, la hoja y el servicio de compatibilidades sin cambiar su código. IMEI y serial se añadirán en I-5. Sin índice nuevo (sección 6).
- **Fuera de I-1:** ofertas, cubos y `TRANSFER`, unidades con IMEI, garantías vendidas, rutas e interfaz. Las compatibilidades siguen por artículo.

### 9.2 I-2 implementada (API)

Implementada el 02/12/2026 en la rama `i-2`, sobre `main` en `c56b5d9`. **Sin migración ni cambios de esquema.** Sin interfaz (I-3). El frontend publicado no cambia.

Código:
- `catalog-api/src/routes/inventory-v2.routes.ts`: rutas y códigos de error;
- `src/repositories/inventory-v2.repository.ts`: operaciones y lecturas;
- `src/services/inventory-v2.ts`: reglas puras (nombre de variante, garantía, búsqueda, ajuste de precio, copia de compatibilidades);
- `src/schemas/inventory-v2.schema.ts`: Zod estricto.

Ensayo: `npm.cmd run test:inventory-v2-api-postgres`.

#### Decisiones del dueño (02/12/2026)

| Tema | Decisión | Sustituye a |
| --- | --- | --- |
| Compatibilidades al agrupar | **Copiar sin migración.** Cada variante de la referencia destino recibe, en su propio conjunto, las compatibilidades activas que le faltan de las demás (la unión), cada copia con un evento `COPIED_FROM` que nombra la compatibilidad, el conjunto y el artículo de origen. Nada se retira ni se borra. El conjunto por referencia puede llegar en I-3. | 1.2 («se crea el conjunto de la referencia… los conjuntos anteriores quedan retirados»). El esquema no lo permite: `compatibility_sets.inventoryItemId` es único (un artículo nunca tiene un segundo conjunto) y una CHECK exige `kind = 'INVENTORY_ITEM'`. |
| Recibos de idempotencia | En `compatibility_operations`, con un `resourceKind` propio por operación (`INVENTORY_CATEGORY_*`, `INVENTORY_PRODUCT_*`, `INVENTORY_VARIANT_*`, `INVENTORY_GROUP`, `INVENTORY_PRICE_BULK`). Mismas reglas: hash SHA-256 sin `requestId` ni `operationId`, respuesta guardada, mismo `operationId` con otro cuerpo = `IDEMPOTENCY_CONFLICT`. **Desde S-2** (10/12/2026), los recibos con equipos (`INVENTORY_UNIT_RECEIVE`, `INVENTORY_BUCKET_ACTION`, `INVENTORY_PRODUCT_CONVERT`) guardan solo ids, movimientos y cantidades, sin IMEI, serial ni nota; al repetir, la variante, la referencia y los equipos se leen de nuevo. Los anteriores se devuelven tal cual. | No había tabla de recibos de inventario; crearla era una migración. |

#### Rutas

Todas bajo `/api/inventory`, privadas, con `Cache-Control: private, no-store` y Zod estricto. Dinero en pesos como cadena de dígitos. Las escrituras llevan `operationId` (uuid) y `requestId` opcional, y responden `{ result: { result, idempotent } }`; las lecturas responden `{ result }` y nunca escriben. `imagePath` nunca sale de la API: la ruta lo cambia por `imageUrl`, firmada una hora en una sola llamada (`null` sin foto o si la firma falla).

| Ruta | Entrada | Salida | Errores propios |
| --- | --- | --- | --- |
| `GET /categories` | — | `categories[]` (`id`, `name`, `icon`, `position`, `version`, `productCount`) | — |
| `POST /categories` | `name` (1-80), `icon?` | `category` (al final del orden) | 409 `CATEGORY_NAME_TAKEN` |
| `PATCH /categories/:id` | `expectedVersion`, `name?`, `icon?` | `category` | 404 `CATEGORY_NOT_FOUND`; 409 `VERSION_CONFLICT`, `CATEGORY_NAME_TAKEN` |
| `PUT /categories/order` | `ids[]`: la lista completa en el orden nuevo | `categories[]` | 409 `CATEGORY_LIST_CHANGED` |
| `POST /categories/:id/delete` | `expectedVersion` | `deleted.id` | 404; 409 `CATEGORY_IN_USE` (con `productCount`), `VERSION_CONFLICT` |
| `GET /products` | `q`, `categoryId` (uuid o `none`), `condition`, `lowStock`, `outOfStock`, `noPrice`, `compatibleModelId`, `status` (`active`, `archived`, `all`), `page` | `products[]` (24 por página, por nombre) con `category`, `primaryImage`, `summary` (`variantCount`, `stock`, `minPrice`, `maxPrice`, `withoutPrice`) y `variants[]` (`name`, `sku`, `barcode`, `attributes`, `condition`, `warrantyDays`, `stock`, `minimumStock`, `price`, `cost`, `termsVersion`, `dataVersion`, `stockVersion`, `imageUrl`); `hasMore` | 400 `INVALID_INVENTORY_QUERY` |
| `GET /products/:id` | — | `product` y `compatibleModels[]` (unión de las compatibilidades activas de sus variantes, con `variantIds`) | 404 `PRODUCT_NOT_FOUND` |
| `POST /products` | `name`, `categoryId?`, `brand?`, `description?`, `variant` (`sku`, `barcode?`, `attributes` ≤ 3, `condition`, `minimumStock`, `warrantyDays?`, `price?`, `cost?`) | `product`, `variantId` | 400 `VARIANT_NAME_TOO_LONG`; 404 `CATEGORY_NOT_FOUND`; 409 `SKU_TAKEN`, `BARCODE_TAKEN` |
| `PATCH /products/:id` | `expectedVersion`, `name?`, `categoryId?`, `brand?`, `description?`, `primaryImageId?` | `product` | 404 `PRODUCT_NOT_FOUND`, `CATEGORY_NOT_FOUND`, `IMAGE_NOT_FOUND`; 409 `VERSION_CONFLICT`, `PRODUCT_ARCHIVED` |
| `POST /products/:id/archive` | `expectedVersion` | `product` | 404; 409 `PRODUCT_HAS_STOCK` (con `stock`), `PRODUCT_ARCHIVED`, `VERSION_CONFLICT` |
| `POST /products/:id/variants` | `variant` | `product`, `variantId` | 404; 409 `PRODUCT_ARCHIVED`, `KIND_NOT_SUPPORTED`, `SKU_TAKEN`, `BARCODE_TAKEN` |
| `PATCH /variants/:id` | `expectedDataVersion`, `sku?`, `barcode?`, `attributes?`, `condition?`, `minimumStock?`, `warrantyDays?`, `terms?` (`expectedVersion`, `price`, `cost`) | `variant` | 404 `VARIANT_NOT_FOUND`; 409 `VERSION_CONFLICT`, `TERMS_VERSION_CONFLICT`, `SKU_TAKEN`, `BARCODE_TAKEN` |
| `POST /products/:id/group` | `expectedVersion` (destino), `variants[]` (`itemId`, `expectedDataVersion`, `attributes?`), hasta 100 | `product`, `moved`, `archivedProducts`, `compatibilities` (`copied`, `conflicts[]`) | 404 `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND`; 409 `VERSION_CONFLICT` (con `itemIds`), `VARIANT_ALREADY_IN_PRODUCT`, `PRODUCT_ARCHIVED`, `KIND_MISMATCH` |
| `GET /search` | `q` (1-160), `limit` (1-50, 20) | `exact` (`productId`, `variantId`, `matchedBy`: `SKU` o `BARCODE`) o `null`; `products[]` con `exact`, `relevance`, `available`, `variantCount`, `imageUrl` y las variantes que coinciden (`price`, `available`, `imageUrl`, `exact`) | 400 `INVALID_INVENTORY_QUERY` |
| `POST /prices` | `items[]` (`itemId`, `expectedTermsVersion` o `null`), hasta 500; `change`: `SET` (`price`), `ADD` (`amount` con signo) o `PERCENT` (`percent`, -100 a 1000, dos decimales) | `items[]` (`previousPrice`, `price`, `termsVersion`, `changed`), `changed` | 404 `VARIANT_NOT_FOUND`; 409 `PRICE_VERSION_CONFLICT`, `PRICE_REQUIRED`, `PRICE_OUT_OF_RANGE` (con `itemIds`) |
| `GET /items` (cambia) | Igual | + `imageUrl` por artículo, nuevo y opcional | — |

**Errores comunes:** 400 `INVALID_INVENTORY_INPUT`; 401 `AUTH_REQUIRED` (sin sesión o cuenta cerrada); 409 `IDEMPOTENCY_CONFLICT`; 500 `INVENTORY_UNAVAILABLE` (al log solo va el código). Cada código lleva `message` en español. Lo ajeno responde como inexistente.

**Bloqueos** (orden de Agents.md): `users` `FOR SHARE` (cuenta abierta) → `inventory-identity-v1` → (agrupar: `compatibility-v1`) → recibo → filas `FOR UPDATE` por tipo y `id`: categoría → referencia → artículo. El precio masivo toma primero `lockAccountForMoney`, porque cambia los términos que lee la venta.

#### Búsqueda: plan con 10 000 variantes

PostgreSQL 17 local, una cuenta con 10 000 variantes (3 334 compatibles con un modelo, 1 000 con «Mármol»), `ANALYZE` hecho. Sin índice nuevo.

| Búsqueda | Referencias | Tiempo |
| --- | ---: | ---: |
| «13pro» (3 334 coincidencias) | 20 | 27,6 ms |
| «marmol» (1 000) | 20 | 12,1 ms |
| «C-5000» (SKU exacto) | 1 | 2,9 ms |
| «zzzz» (ninguna) | 0 | 2,8 ms |

Plan de «13pro»: `Seq Scan on inventory_items` filtrado por dueño y `searchKey ~~ '%13pro%'` (3 334 de 10 009 filas; la cuenta es casi toda la tabla, así que el índice por dueño no ayuda) → `Hash Join` con `inventory_products` activas del dueño → `Sort` + `GroupAggregate` por referencia → `top-N heapsort` de 20. El costo crece con las coincidencias, no con la página. Con unas 100 000 variantes por cuenta habrá que proponer `pg_trgm` (sección 6).

#### Interpretaciones

1. **Nombre de la variante.** Con atributos, «referencia · valores». La única variante de una referencia sigue su nombre. Una variante sin atributos entre varias (un artículo agrupado sin atributos) conserva su nombre: así dos variantes no quedan con el mismo.
2. **Filtros de la lista:** una referencia entra si alguna variante cumple el filtro, y trae todas sus variantes. «Stock bajo» es la regla de Inicio: mínimo > 0 y 0 < stock ≤ mínimo.
3. **Archivar:** no hay ruta para desarchivar en I-2. Una referencia archivada no se edita, no recibe variantes ni agrupa, sale de la búsqueda y aparece con `status=archived`. Una categoría cuenta también sus referencias archivadas.
4. **Búsqueda:** una variante coincide si su clave contiene el texto compacto o todas sus palabras. Por referencia solo vienen las variantes que coinciden, con `variantCount` total. `exact`: SKU (sin distinguir mayúsculas) o código de barras (exacto).
5. **Precio masivo:** `SET` con el mismo precio no crea versión (el trigger solo sube con un cambio) y responde `changed: false`. `SET` crea los términos de una variante que no los tiene; `ADD` y `PERCENT` exigen precio. El porcentaje redondea a pesos, a la mitad hacia arriba. El costo no cambia.
6. **Agrupar:** pide la versión del destino y la `dataVersion` de cada variante movida; los atributos son opcionales. Las referencias que quedan vacías se archivan; las demás suben de versión. En la copia de compatibilidades gana `VERIFIED` (con su evidencia y su verificador) sobre `PENDING`. No se copian modelos retirados. Una variante con ese modelo `REJECTED` o `WITHDRAWN`, o con su conjunto retirado, no se toca y aparece en `conflicts`.
7. **Foto:** la de la variante si tiene una principal; si no, la principal de la referencia. `primaryImageId` debe ser una foto de una variante de esa referencia (el trigger de I-1 solo exige que sea del dueño).
8. **Tipo:** todo se crea `QUANTITY` y el tipo no se envía ni se cambia (UNIT en I-5, SERVICE en I-7).
9. **`GET /inventory/items`** conserva su forma y su búsqueda por nombre o SKU; solo gana `imageUrl`. La búsqueda nueva es `GET /search`.
10. **Eventos `COPIED_FROM`** aparecen en el historial de compatibilidades del artículo; la pantalla publicada muestra el tipo tal cual, como los demás.

#### Despliegue y compatibilidad

- **Sin migración:** usa el esquema de I-1. La API se publica sola.
- **API nueva con el frontend publicado:** las rutas de inventario, lotes, hoja, compatibilidades, publicación y Vender no cambian. `GET /inventory/items` añade `imageUrl` y `parsePosItems` copia solo los campos que conoce. El historial de compatibilidades acepta cualquier `eventType`.
- **Frontend publicado con la API anterior:** sin cambios, porque esta fase no toca el frontend.

### 9.3 I-3 implementada (pantalla de Inventario)

Implementada el 02/12/2026 en la rama `i-3`, sobre `main` en `82c0efa` (I-2 publicada). **Sin migración.** Una ruta de API nueva, de solo lectura: `GET /inventory/summary`. Diseño: [R5](diseno/README.md#r5--inventario-v2-dashboardinventario-i-3) y la maqueta [`inventario.png`](diseno/inventario.png).

Código: `catalog-generator/components/inventory-v2/` (`InventoryPage.tsx`, `ProductPanel.tsx`, `dialogs.tsx`, `shared.tsx`) y `lib/inventory-v2-ui.mjs`. En la API, `summary` en `inventory-v2.repository.ts` y su ruta.

#### Qué hace

| Parte | Comportamiento | API |
| --- | --- | --- |
| Cabecera | «Inventario · Tus productos, precios y existencias», «Importar / Exportar» (lleva a los lotes INV1 y la exportación de `/dashboard/inventario/lotes`) y «Agregar producto». | — |
| Cifras | Productos (n variantes), Valor a costo (con el precio de venta y las variantes sin costo), Stock bajo (n agotados). Si la ruta no responde, la sección se oculta. | `GET /inventory/summary` (nueva) |
| Búsqueda | Una caja: «Busca por modelo («13 pro»), nombre, diseño o código». Al escribir filtra la lista; Enter (lo que envía el lector de código de barras) busca la coincidencia exacta y abre la ficha en esa variante. | `GET /products?q=`, `GET /search` |
| Filtros | Categoría (con «Sin categoría»), chips Todos, Stock bajo · n, Agotados · n, Sin precio y Usados. | `GET /products` |
| Lista | Una fila por referencia: casilla para agrupar, foto, nombre, tipo, categoría y marca; variantes en chips «diseño · precio · stock» (naranja baja, roja agotada); rango de precio y margen; unidades con barra frente al mínimo; estado. 24 por página. | `GET /products` |
| Ficha | Panel lateral (hoja inferior en móvil), enlace `?producto=<id>&variante=<id>`. Pestañas con flechas del teclado: **Variantes** (tabla, «Agregar variante», selección y «Cambiar precio»), **Existencias** (−/+, entrada, salida o ajuste y los 5 últimos movimientos), **Ficha** (producto, variante con precio y costo, fotos, compatibilidades con el bloque actual, archivar) y **Movimientos** (historial paginado). «Publicar en la tienda» está **oculto desde C-1**: nunca funcionó ([diagnóstico, 4.2](catalog-diagnosis.md#4-fallos-actuales-encontrados)) y lo reemplaza el bloque de Catálogo. | `GET/PATCH /products/:id`, `POST /products/:id/variants`, `PATCH /variants/:id`, `POST /products/:id/archive`, rutas publicadas de movimientos, imágenes, compatibilidades y publicación |
| Cambiar precio | Precio fijo, pesos o porcentaje, con vista previa antes de confirmar. Un conflicto de versión no aplica nada y ofrece «Recargar». | `POST /prices` |
| Agrupar | Con dos o más productos marcados: qué producto se queda, nombre, atributo y valor por variante. Muestra las compatibilidades que no se copiaron. | `PATCH /products/:id`, `POST /products/:id/group`, `PATCH /variants/:id`, `GET /device-models/:id` |
| Categorías | Diálogo: crear, renombrar, subir y bajar, eliminar (la que tiene productos no se elimina). | rutas de categorías |
| Móvil | Tarjetas por referencia; en un producto de una variante, − / + abren una confirmación con «Conteo rápido» ya escrito, editable y obligatorio. | movimientos |
| Hoja | «Editar en hoja de cálculo» sale del menú y de la pantalla. `/dashboard/inventario/hoja` muestra un aviso con enlace a Importar / Exportar. La tabla `inventory_workbooks` no se toca. | — |

Las operaciones usan `useSafeCommand`: una `operationId` por intención, la misma en «Reintentar», y un `requestId` nuevo en cada envío. Los movimientos usan la ruta publicada, cuya clave se llama `key`: `useSafeCommand` ganó `keyField`. Ningún código de error aparece en crudo (`inventoryFailure`).

#### Diferencias con la maqueta

| Maqueta | Implementado | Por qué |
| --- | --- | --- |
| Tarjeta Averiados, chips Averiados, Celulares, Accesorios y Servicios, «Existencias por estado», «Marcar averiado», «Reparar · Proveedor», «Dar de baja» | Ocultos | Cubos en I-4; tipos UNIT y SERVICE en I-5 e I-7. |
| «Busca por modelo…, código o IMEI» | Sin IMEI | Las unidades con IMEI llegan en I-5. |
| «compatible con iPhone 13 Pro» y «2 averiados» en la fila | En la ficha | La lista de la API no trae compatibilidades (sin rutas nuevas en I-3); los averiados son de I-4. |
| «132 variantes · 6 servicios» | «n variantes» | No hay servicios todavía. |
| «$ 18,4 M» | Completo si cabe; si no, la forma corta | Regla de importes de F2-4c (`FitAmount`). |
| «Guardar cambios» al pie de la ficha | «Guardar producto» y «Guardar variante» en la pestaña Ficha | Cada bloque tiene su versión (`version`, `dataVersion`, términos). |
| Tabla de cuatro columnas junto a la ficha | Con la ficha abierta, la fila pasa a dos líneas | La columna no da para cuatro columnas a 1440 px con la ficha de 30 rem. |
| Filtro «Categoría: Todas» | Selector y botón «Categorías» | Las categorías se crean y ordenan desde su diálogo. |

#### Interpretaciones

1. **Búsqueda única.** La lista se filtra con `GET /products?q=`, que usa la misma clave que `/search` y admite filtros y páginas. `/search` se usa al pulsar Enter, para la coincidencia exacta del lector (SKU o código de barras).
2. **Margen** = (precio − costo) / precio, en porcentaje entero hacia abajo, por variante; la fila muestra el rango. Se calcula en el navegador con el precio y el costo del servidor (no es un importe). Los totales sí vienen del servidor.
3. **Barra de existencias:** el mínimo total queda en la mitad de la barra; naranja en o bajo el mínimo y roja en 0.
4. **Estado de la referencia:** Archivado, Agotado (todas sus variantes en 0), Stock bajo (alguna baja o agotada), Sin precio, Disponible.
5. **Vista previa del precio masivo:** con la regla del servidor (pesos enteros, mitad hacia arriba); lo que queda es lo que responde el servidor.
6. **Agrupar:** se propone conservar el producto con más variantes. Son tres pasos (renombrar, agrupar, atributos de las variantes que se quedan), cada uno con su `operationId`; «Reintentar» sigue desde el pendiente. Un valor vacío conserva el nombre de la variante.
7. **− / + rápido:** una entrada o salida de 1 unidad (no un ajuste), con motivo «Conteo rápido». En productos con varias variantes, desde Existencias.
8. **Fotos:** subir usa la ruta publicada de imágenes (sin clave de idempotencia, como hoy); «Usar como foto del producto» es un `PATCH` con versión.
9. **Archivar** está en la pestaña Ficha; con existencias, el servidor lo rechaza y la ficha lo dice.
10. **La hoja:** se retiraron sus componentes (`FreeWorkbook`, `WorkbookReading`) y la ficha anterior (`InventoryDetails`), sin consumidores. Las dependencias de Univer se quitaron en T-2 (07/12/2026).

#### Pruebas

- `scripts/verify-inventory-v2-ui.mjs` (en `npm test`): reglas y validadores.
- `npm.cmd run test:inventory-browser`, reescrita para I-3 (14 bloques) contra una API simulada con las reglas de I-2.
- `test:compatibilities-browser` abre el bloque desde la pestaña Ficha.
- API: pruebas unitarias de `GET /inventory/summary` (ruta y repositorio con dobles estrictos) y la etapa `SUMMARY` de `test:inventory-v2-api-postgres`.

#### Despliegue y compatibilidad

- **Sin migración.** Un push publica la API (con `GET /inventory/summary`) y el frontend a la vez.
- **Frontend nuevo con la API anterior** (sin la ruta de cifras): las cifras se ocultan; el resto usa rutas de I-2, ya publicadas.
- **Frontend anterior con la API nueva:** la ruta nueva no se usa; nada cambia.

### 9.4 I-4 implementada (averiados)

Implementada el 02/12/2026 en la rama `i-4`, sobre `main` en `6d288a8` (I-3 publicada). **Una migración aditiva**, `20261202100000_inventory_damaged_buckets`, que el dueño aplica con el [runbook](despliegue-i-4.md) antes del push. Ensayo: `npm.cmd run test:inventory-damaged-postgres`.

#### Esquema

| Objeto | Qué hace |
| --- | --- |
| Tipo `InventoryBucket` | `AVAILABLE`, `DAMAGED`, `AT_SUPPLIER`. |
| `inventory_items.damagedStock`, `atSupplierStock` | Contadores de los cubos averiado y en proveedor (0 por defecto). `stock` sigue siendo el disponible. CHECK `inventory_items_buckets_check`: nunca negativos. |
| `inventory_movements.bucket` | El cubo con el que cuadra la fila; `AVAILABLE` por defecto (todo lo existente y lo que escribe la API anterior). |
| `transferId` (+ índice) | Une las dos filas de un `TRANSFER`. |
| `lossUnitCost`, `lossTotal` | Copia de la pérdida de una baja (BigInt). Sin costo, ambos nulos («baja sin costo»). |
| `supplierName`, `supplierNote` | Proveedor en texto libre hasta F2c, en filas del cubo en proveedor. |
| `inventory_versions` (sustituida) | `stockVersion` sube cuando cambia cualquiera de los tres contadores. |
| `inventory_transfer_pair` (trigger diferido) | Al confirmar: cada `transferId` tiene exactamente dos filas `TRANSFER` del mismo artículo y cantidad, en dos cubos distintos, una que sale y otra que entra. |

**CHECK del libro, después de I-4:**
- `type`: `IN`, `OUT`, `ADJUSTMENT` o `TRANSFER` (sustituye la de la primera migración).
- `balance` (sustituida): cada fila cuadra contra **su** cubo. `IN` suma y `OUT` resta su cantidad, sin `transferId`; `ADJUSTMENT` deja el saldo en la cantidad contada, solo en `AVAILABLE`; `TRANSFER` exige `transferId` y sale o entra por su cantidad. `IN`, `OUT` y `ADJUSTMENT` en el cubo disponible no cambian de significado.
- `sale_role_type` (sustituida): confirmación `OUT`, cancelación y devolución revendible `IN`, todas en `AVAILABLE`; devolución dañada `IN` en `DAMAGED`.
- `bucket` (nueva): fuera de `AVAILABLE` solo traslados y bajas manuales, o una devolución dañada.
- `transfer` (nueva): un `TRANSFER` es de origen `MANUAL`.
- `loss` (nueva): solo una baja (`OUT` fuera de `AVAILABLE`) lleva pérdida, con total = costo unitario × cantidad.
- `supplier` (nueva): el proveedor solo en filas de `AT_SUPPLIER`, sin texto en blanco.
- Se conservan: `delta`, `origin`, `batch`, cantidades y saldos ≥ 0, y la inmutabilidad del libro.

#### API

| Ruta | Entrada | Salida | Errores |
| --- | --- | --- | --- |
| `POST /inventory/variants/:id/buckets` (nueva) | `operationId`, `requestId?`, `action` (`DAMAGE`, `REPAIR`, `SEND_TO_SUPPLIER`, `RETURN_FROM_SUPPLIER`, `SUPPLIER_WRITE_OFF`, `WRITE_OFF`), `quantity`, `reason` (3 a 300), `supplierName?`, `supplierNote?` (solo hacia o desde el proveedor) | `variant` con sus tres cubos, `movements`, `loss` (`unitCost`, `total`) o `null`, `writeOffWithoutCost` | 404 `VARIANT_NOT_FOUND`; 409 `INSUFFICIENT_BUCKET_STOCK` (con `bucket` y `available`), `BUCKET_LIMIT`, `KIND_NOT_SUPPORTED`, `IDEMPOTENCY_CONFLICT` |
| `GET /inventory/summary` (cambia) | — | + `damagedUnits`, `damagedValueAtCost`, `atSupplierUnits`, `lossesThisMonth`, `writeOffsThisMonth`, `writeOffsWithoutCostThisMonth` | — |
| `GET /inventory/products` y `/products/:id` (cambian) | + filtro `damaged=true` | + `damagedStock` y `atSupplierStock` por variante y en el resumen de la referencia | — |
| `POST /products/:id/archive` (cambia) | — | — | `PRODUCT_HAS_STOCK` mira los tres cubos (con `stock`, `damagedStock`, `atSupplierStock`) |
| `POST /sales/:id/returns` (cambia) | — | La cantidad dañada entra al cubo averiado con su movimiento (`SALE_RETURN_DAMAGED`, clave `<operationId>:damaged`) | — |
| `GET /inventory/items/:id/movements` (cambia) | — | + `bucket`, `transferId`, `lossUnitCost` y `lossTotal` (cadena), `supplierName`, `supplierNote` | — |

Las acciones siguen el orden de bloqueo: `lockAccountForMoney`, `inventory-identity-v1`, recibo (en `compatibility_operations`, `resourceKind` `INVENTORY_BUCKET_ACTION`), artículo `FOR UPDATE`. Las devoluciones ya tomaban el bloqueo de dinero y ahora bloquean también los artículos con unidades dañadas.

#### Interfaz

- **Inventario:** la tarjeta «Averiados» (unidades, su valor a costo, en proveedor y «Pérdidas del mes: $X · n bajas sin costo») y el chip «Averiados · n». En la fila, «n averiados · n en proveedor».
- **Ficha → Existencias:** «Existencias por estado» (Disponibles, Averiados, En proveedor) y las seis acciones, cada una con su diálogo (cantidad, motivo obligatorio y, hacia o desde el proveedor, nombre y nota). Las bajas muestran la pérdida antes de confirmar («Pérdida: $ 24.000 ($ 12.000 de costo por unidad)» o «se registra como baja sin costo»).
- **Historial:** cada traslado en una línea («Marcado como averiado · Disponible → Averiado»); las bajas con su pérdida; «Devolución dañada».
- **Detalle de la venta:** el diálogo de devolución dice «lo dañado pasa a averiados».
- Con una API anterior a I-4, la tarjeta y el chip se ocultan y los cubos se leen como 0.

#### Interpretaciones

1. **Una ruta con `action`** en lugar de seis: la misma validación, recibo y bloqueo; la tabla de la sección 4 vive en `BUCKET_ACTIONS`.
2. **«El proveedor no responde o rechaza»** es `SUPPLIER_WRITE_OFF`: baja desde en proveedor, con la pérdida del costo de referencia, igual que la baja desde averiado.
3. **Pérdida:** el costo de referencia vigente de la variante al dar de baja. La pérdida del mes suma `lossTotal` de las bajas cuyo `createdAt` cae en el mes de Bogotá; las bajas sin costo se cuentan aparte.
4. **Proveedor:** se copia tal como se envía, en las filas del cubo en proveedor (la entrada al enviar, la salida al volver y la baja). Es opcional.
5. **Claves del libro:** la primera fila usa el `operationId` y la segunda `<operationId>:2`. Una devolución con parte revendible y parte dañada del mismo artículo usa dos claves (`<operationId>` y `<operationId>:damaged`).
6. **Archivar** exige los tres cubos en 0 (sección 8).
7. **La tienda** sigue leyendo `stock` (el cubo disponible): las averiadas no cuentan, sin cambios en el catálogo.
8. **El − / + rápido y los ajustes** siguen solo en el cubo disponible.

#### Pruebas

- API: `planBucketAction` y el esquema (unitarias), la ruta con doble estricto, las cifras nuevas del resumen y las devoluciones dañadas en `sale-integrity.test.ts`.
- `test:inventory-damaged-postgres` (nuevo): migración sobre 10 000 artículos y 100 000 movimientos en 1,2 a 2,1 s; la consulta previa del runbook antes y después; las CHECK; el `INSERT` de la API publicada; cada transición; saldo insuficiente; pérdida con y sin costo; devolución dañada; suma por cubo igual al libro; reintentos; aislamiento.
- `test:inventory-v2-schema-postgres` aplica ahora las migraciones posteriores a I-1 antes de comparar la deriva.
- Frontend: `verify-inventory-v2-ui` (cubos, pérdida, historial), `test:inventory-browser` (bloque 8b y móvil) y `test:sale-detail-browser` (el aviso de la devolución).

### 9.5 I-5a implementada (celulares por IMEI: esquema y API)

Implementada el 03/12/2026 en la rama `i-5a`, sobre `main` en `bc899d3` (I-4). **Una migración aditiva**, `20261203100000_inventory_units`, que el dueño aplica con el [runbook](despliegue-i-5a.md) antes del push. Sin interfaz (I-5b). Ensayo: `npm.cmd run test:inventory-units-postgres`.

Código: `src/services/inventory-units.ts` (reglas puras: Luhn, identificadores repetidos, columna «Unidad» de la sección 4), `src/repositories/inventory-units.ts` (bloqueo, transición con su evento, alta, IMEI tomado), `src/services/sale-units.ts` (elegir, apartar, entregar, cancelar y devolver por unidad, y sus mensajes) y los cambios en `inventory-v2.repository.ts`, `sale.service.ts` y sus rutas.

#### Esquema

| Objeto | Qué hace |
| --- | --- |
| Tipo `InventoryUnitStatus` | `AVAILABLE`, `RESERVED`, `SOLD`, `DAMAGED`, `IN_REPAIR`, `AT_SUPPLIER`, `WRITTEN_OFF`. |
| `inventory_units` | Un equipo: dueño, variante, IMEI 1 (14 a 16 dígitos), IMEI 2 y serial opcionales, condición, costo de compra opcional (BigInt), nota, estado y `version`. Únicos por dueño: IMEI 1, IMEI 2 y serial (índices) y un IMEI contra el otro hueco (trigger); desde F2c-5b no cuenta el equipo de una compra anulada ([9.24](#924-f2c-5b-el-imei-de-una-compra-anulada)). FK `(itemId, ownerId)` → `inventory_items(id, userId)`; `UNIQUE (id, ownerId)` e `(id, itemId)` para las FK de los demás. |
| `inventory_unit_events` | Historial inmutable: `unitVersion` (sin huecos, único por unidad), acción, de qué estado a cuál, motivo, `operationId`, venta y actor. FK `(unitId, ownerId)` y `(saleId, ownerId)` → `"Sale"(id, userId)`. |
| `sale_line_units` | Qué unidades lleva cada línea de venta, con copia de IMEI, serial y costo de la unidad; abierta hasta la cancelación o la devolución (`releasedAt`, `releaseKind`, `returnId`, una sola vez). FK `(saleId, ownerId)`, `saleLineId`, `(saleId, itemId)` → `"SaleLine"(saleId, inventoryItemId)`, `(unitId, ownerId)`, `(unitId, itemId)` y `returnId`. Índice único parcial: una unidad en una sola línea abierta. |
| `inventory_movements.unitId` | FK `(unitId, itemId)` → `inventory_units(id, itemId)` (diagnóstico 3.10). CHECK: con unidad, cantidad 1 y tipo `IN`, `OUT` o `TRANSFER`. |
| Triggers | `inventory_unit_guard` (unidad solo de una referencia `UNIT`, entra `AVAILABLE` con versión 1, IMEI único en los dos huecos, identidad inmutable, versión +1 por cambio de estado); `inventory_unit_event_guard` (solo `INSERT`; continúa la cadena por las transiciones permitidas); `inventory_unit_history` (diferido: cada versión y estado tienen su evento); `inventory_unit_counters` en unidades, artículos y referencias (diferido: en una variante `UNIT`, `stock` = `AVAILABLE`, `damagedStock` = `DAMAGED` + `IN_REPAIR`, `atSupplierStock` = `AT_SUPPLIER`; una variante de otro tipo no tiene unidades); `inventory_movement_unit_guard` (un movimiento de una variante `UNIT` nombra su unidad); `inventory_product_kind_guard` (una referencia `UNIT` con unidades sigue `UNIT`); `sale_line_unit_guard` (línea de la misma venta y artículo, IMEI copiado de la unidad, solo se libera una vez, nada se borra). |
| Tipo `UNIT` | Ya existía en `InventoryProductKind` desde I-1; I-5a lo admite en la API. |

Transiciones permitidas: nada → `AVAILABLE`; `AVAILABLE` → `RESERVED`, `SOLD`, `DAMAGED`; `RESERVED` → `SOLD`, `AVAILABLE`; `SOLD` → `AVAILABLE`, `DAMAGED`; `DAMAGED`/`IN_REPAIR` → `AVAILABLE`, `AT_SUPPLIER`, `WRITTEN_OFF` o entre sí; `AT_SUPPLIER` → `AVAILABLE`, `WRITTEN_OFF`. `WRITTEN_OFF` es final.

#### API

Todas privadas, con `Cache-Control: private, no-store`. Las escrituras de inventario siguen las reglas de 9.2 (Zod estricto, `operationId`, recibo en `compatibility_operations`, `{ result: { result, idempotent } }`) y toman `lockAccountForMoney` → `inventory-identity-v1` → recibo → referencia → artículo → unidades `FOR UPDATE` por `id`. Las de venta, el orden de siempre (dinero → cliente → venta → artículos) con las unidades al final.

| Ruta | Entrada | Salida | Errores |
| --- | --- | --- | --- |
| `POST /inventory/products` (cambia) | + `kind` (`UNIT` o `QUANTITY`; omitido = `QUANTITY`) | La variante `UNIT` recibe la garantía de su condición: nueva 180, usada o reacondicionada 30 | — |
| `POST /inventory/products/:id/variants` (cambia) | — | También en referencias `UNIT` (garantía igual) | `KIND_NOT_SUPPORTED` solo para `SERVICE` |
| `POST /inventory/variants/:id/units` (nueva) | `units[]` (1 a 100: `imei1`, `imei2?`, `serial?`, `condition?`, `purchaseCost?`, `note?`), `reason?` | `variant`, `units`, `movements` (un `IN` de 1 por unidad), `warnings` (`IMEI_CHECK_DIGIT`) | 400 `IMEI_REPEATED`, `SERIAL_REPEATED`; 404 `VARIANT_NOT_FOUND`; 409 `IMEI_TAKEN`/`SERIAL_TAKEN` (con `productId`, `productName`, `variantId`, `variantName`), `UNIT_KIND_REQUIRED`, `PRODUCT_ARCHIVED`, `BUCKET_LIMIT` |
| `POST /inventory/products/:id/convert` (nueva) | `expectedVersion`, `kind: "UNIT"`, `variants[]` (todas: `itemId`, `expectedStockVersion`, `units[]`) | `product`, `warnings` | 404 `PRODUCT_NOT_FOUND`; 409 `VERSION_CONFLICT`, `PRODUCT_ARCHIVED`, `PRODUCT_ALREADY_UNIT`, `KIND_NOT_SUPPORTED`, `CONVERSION_VARIANTS_MISMATCH`, `CONVERSION_HAS_DAMAGED`, `UNITS_COUNT_MISMATCH` (con `variants`), `VARIANT_HAS_OPEN_SALES` (con `saleIds`), `IMEI_TAKEN`, `SERIAL_TAKEN` |
| `POST /inventory/variants/:id/buckets` (cambia) | + `unitIds` (tantos como `quantity`), `replacement?` (solo `RETURN_FROM_SUPPLIER` con un equipo) | + `units` (`id`, `status`, `loss`, `replacedBy`), `replacement`, `warnings`; `movements[].unitId` | 400 `UNITS_NOT_ALLOWED` (en `QUANTITY`); 404 `UNIT_NOT_FOUND`; 409 `UNITS_REQUIRED`, `UNIT_WRONG_STATE` (con `unitIds` y `expected`), `IMEI_TAKEN` |
| `GET /inventory/variants/:id/units` (nueva) | `status?`, `page` | `variant`, `counts` por estado, `units` (50 por página, con `saleId` si está en una venta abierta), `hasMore` | 404 `VARIANT_NOT_FOUND`; 400 `INVALID_INVENTORY_QUERY` |
| `GET /inventory/units/lookup?q=` (nueva) | IMEI o serial exacto | `unit` con `matchedBy`, `variant`, `product`, `saleId`; o `null` | — |
| `GET /inventory/units/:id` (nueva) | — | El equipo con `events` (en orden) y `sales` | 404 `UNIT_NOT_FOUND` |
| `GET /inventory/search` (cambia) | — | Un IMEI o serial exacto da `exact` con `matchedBy` `IMEI`/`SERIAL`, `unitId` y `unitStatus` | — |
| `GET /inventory/products`, `/products/:id`, `/summary` (cambian) | — | `units` por variante (`available`, `reserved`, `sold`, `damaged`, `inRepair`, `atSupplier`, `writtenOff`; `null` fuera de `UNIT`), `summary.reservedUnits`; el resumen gana `units` | — |
| `POST /sales/:id/confirm` (cambia) | + `units[]` (`inventoryItemId`, `unitIds`) | Con `deliverImmediately` las unidades pasan a `SOLD`; si no, a `RESERVED`. Las líneas traen `units` | 409 `UNITS_REQUIRED` (con `lines`), `UNIT_NOT_AVAILABLE` (con `unitIds`); 404 `UNIT_NOT_FOUND`; 400 `UNITS_NOT_ALLOWED`, `UNIT_REPEATED` |
| `POST /orders/:id/convert-to-sale` (cambia) | + `units[]`, solo con `mode: CONFIRMED` | Unidades `RESERVED` | Los mismos |
| `POST /sales/:id/deliver` (cambia) | — | `RESERVED` → `SOLD` | — |
| `POST /sales/:id/cancel` (cambia) | — | `RESERVED` → `AVAILABLE`, un `IN` de 1 por unidad | — |
| `POST /sales/:id/returns` (cambia) | + `lines[].units[]` (`unitId`, `disposition`: `RESELLABLE`/`DAMAGED`) | Revendible `SOLD` → `AVAILABLE` (`IN` disponible); dañada `SOLD` → `DAMAGED` (`IN` al cubo averiado, como I-4) | 409 `UNITS_REQUIRED`, `UNIT_RETURN_UNSUPPORTED`; 400 `RETURN_UNITS_MISMATCH`, `UNITS_NOT_ALLOWED`; 404 `UNIT_NOT_FOUND` |
| `GET /sales`, `/sales/:id` (cambian) | — | `lines[].units` (`unitId`, `imei1`, `imei2`, `serial`, `releasedAt`, `releaseKind`, `returnId`), nunca el costo | — |
| `POST /inventory/items/:id/movements` y lotes INV1 (cambian) | — | — | 409 `UNIT_TRACKED` en una variante `UNIT` |

Cada código lleva `message` en español; ninguno llega en crudo a la pantalla.

#### Interpretaciones

1. **IMEI:** 14 a 16 dígitos (15 = IMEI con dígito Luhn, 16 = IMEISV, 14 = sin dígito); se quitan espacios y guiones. Solo el de 15 se valida con Luhn y, si falla, avisa (`warnings`) sin bloquear ni pedir confirmación. IMEI 1 e IMEI 2 comparten el espacio de unicidad. IMEI 1 es obligatorio en cada equipo.
2. **IMEI repetido:** se rechaza aunque la unidad esté vendida o dada de baja (un equipo recomprado a un cliente se gestionará con su flujo propio). El error nombra la referencia y la variante. Otra cuenta puede registrar el mismo IMEI y nunca sabe que existe en otra.
3. **Unidades al vender:** se envían por artículo (`inventoryItemId`), porque una venta tiene una línea por artículo. Se eligen al confirmar o al convertir; el borrador no las lleva. La conversión de pedidos sigue creando una venta confirmada (F2a-3c): las unidades quedan `RESERVED`.
4. **Un movimiento por unidad:** cada equipo que entra, sale o cambia de cubo tiene su fila de cantidad 1 con `unitId` y clave `<operationId>:<unitId>` (la segunda fila de un traslado, `…:2`). Las líneas `QUANTITY` siguen con una fila por línea.
5. **Conversión `QUANTITY` → `UNIT`:** es por referencia (el tipo vive en la referencia) e incluye todas sus variantes, cada una con tantos IMEI como su stock disponible y sus otros cubos en 0. Escribe un `OUT` de todo el stock («Conversión a equipos con IMEI») y un `IN` de 1 por unidad nueva, así cada unidad entra con su movimiento. La garantía 0 pasa a la de `UNIT`. Se rechaza con ventas confirmadas sin entregar, porque su cancelación no tendría unidad que devolver.
6. **Devoluciones de ventas anteriores a la conversión:** resuelto en I-5b (9.6): la devolución pide el IMEI del equipo devuelto y lo registra.
7. **Averiados por unidad:** `quantity` debe ser igual al número de `unitIds`. `IN_REPAIR` cuenta como averiado; ninguna acción de I-4 lleva a él (queda para el taller, F4). Reparar, enviar al proveedor y dar de baja aceptan `DAMAGED` o `IN_REPAIR`.
8. **Reposición del proveedor:** `RETURN_FROM_SUPPLIER` con `replacement` es un `TRANSFER` cuya salida (en proveedor) nombra la unidad vieja y cuya entrada (disponible) nombra la nueva. La vieja queda `WRITTEN_OFF` con el evento `REPLACED_BY_SUPPLIER` y el motivo «Reemplazada por el proveedor»; no es una pérdida. La nueva hereda la condición y el costo de la vieja salvo que se indiquen.
9. **Pérdida por unidad:** el costo de la unidad y, si no tiene, el costo de referencia; `loss.unitCost` solo cuando la acción es de un equipo.
10. **Valor a costo del resumen:** sigue con el costo de referencia (como en I-3 e I-4), también para las variantes `UNIT`.
11. **Movimientos manuales, lotes y la hoja:** una variante `UNIT` no admite entradas, salidas, ajustes ni lotes (`UNIT_TRACKED`); su stock cambia con sus equipos. El lote falla al aplicarse, no en la vista previa.
12. **Búsqueda:** la clave de búsqueda no incluye IMEI ni serial (una coincidencia parcial de un IMEI no tiene sentido y la clave crecería con cada equipo); la búsqueda rápida y `GET /units/lookup` los encuentran por coincidencia exacta.
13. **Privacidad:** IMEI, serial y costo no están en ninguna tabla ni respuesta de la tienda o de los pedidos; la venta muestra IMEI y serial, nunca el costo de la unidad.

#### Pruebas

- API: `inventory-units.test.ts` (Luhn, identificadores repetidos, columna «Unidad», garantía, elección y devolución por unidad, esquemas), rutas nuevas en `inventory-v2.routes.test.ts`, el resumen con unidades y el detalle de venta con unidades (`customer-sales.test.ts`).
- `test:inventory-units-postgres` (nuevo): ver [estado](estado.md).
- `test:inventory-damaged-postgres` aplica las migraciones posteriores a I-4 antes de comparar la deriva.

### 9.6 I-5b implementada (celulares por IMEI: interfaz)

Implementada el 03/12/2026 en la rama `i-5b`, sobre `main` en `35316ef` (I-5a publicada). **Sin migración.** Diseño: [R5 · Celulares por IMEI](diseno/README.md#r5--celulares-por-imei-i-5b). Código: `catalog-generator/components/inventory-v2/units.tsx`, `components/sell/UnitPicker.tsx`, `lib/inventory-units-ui.mjs` y los cambios en Inventario, Vender, Pedidos y el detalle de la venta.

#### Cambios de API (dos commits aparte, sin migración)

| Ruta | Cambio |
| --- | --- |
| `POST /sales/:id/returns` | Una línea `UNIT` sin equipos registrados (vendida antes de la conversión) acepta `units: [{ newUnit: { imei1, imei2?, serial?, condition?, purchaseCost?, note? }, disposition }]` en lugar de responder `UNIT_RETURN_UNSUPPORTED`. El equipo se registra (evento `RECEIVED` en esa venta), se une a la línea con su IMEI y entra revendible (`AVAILABLE`) o averiado (`DAMAGED`, con su movimiento al cubo averiado). Sin esos equipos: `UNITS_REQUIRED` con `legacy: true`; equipos existentes en esa línea: `RETURN_UNITS_MISMATCH`; IMEI tomado: `IMEI_TAKEN`. Toma `inventory-identity-v1` después del bloqueo de dinero y antes de la venta. Sin migración: el evento, la transición `AVAILABLE` → `DAMAGED` y la fila de `sale_line_units` (insertada abierta y liberada en la misma transacción) ya los admite el esquema de I-5a. Etapa `LEGACY_RETURN` de `test:inventory-units-postgres`. |
| `GET /inventory/products` | Filtro `kind` (`UNIT`, `QUANTITY`, `SERVICE`) para los chips «Celulares» y «Accesorios». |
| `GET /inventory/items` | Cada artículo trae `kind` (nuevo, opcional): Vender sabe qué líneas piden equipos. |

#### Qué hace la interfaz

| Lugar | Comportamiento | API |
| --- | --- | --- |
| Inventario | Chips «Celulares» y «Accesorios»; fila de celular con «n equipos · n IMEI registrados» y la condición en los chips. Un IMEI exacto en el buscador abre la ficha en ese equipo. | `GET /products?kind=`, `GET /search` |
| Agregar producto | «Por cantidad» o «Por unidad (IMEI)»; la garantía se explica según la condición (la rellena el servidor). | `POST /products` con `kind` |
| Ficha · Equipos | Cifras por estado, «Registrar equipos», las seis acciones por equipo, la lista con estado y filtro, y el historial de cada equipo. | `GET /variants/:id/units`, `GET /units/:id`, `POST /variants/:id/units`, `POST /variants/:id/buckets` |
| Ficha · Ficha | «Convertir a por unidad (IMEI)» en productos por cantidad. | `POST /products/:id/convert` |
| Vender | Escanear un IMEI agrega ese equipo; al cobrar o confirmar, la hoja «Elige los equipos» completa los que falten; `UNIT_NOT_AVAILABLE` quita el equipo tomado y vuelve a abrir la hoja con el aviso. | `GET /units/lookup`, `GET /variants/:id/units?status=AVAILABLE`, `POST /sales/:id/confirm` con `units` |
| Pedidos | Convertir un pedido con celular: la respuesta `UNITS_REQUIRED` abre la misma hoja y se reenvía con los equipos. | `POST /orders/:id/convert-to-sale` con `units` |
| Detalle de la venta | IMEI de cada línea; devolución equipo por equipo; la de una línea anterior a la conversión pide el IMEI del equipo devuelto. | `GET /sales/:id`, `POST /sales/:id/returns` |

Todas las escrituras usan `useSafeCommand` (una `operationId` por intención, la misma al reintentar). Ningún código aparece en crudo: los de equipos tienen su texto en `inventory-v2-ui.mjs`, `sales-ui.mjs` y `order-conversion.mjs`.

#### Diferencias con la maqueta

| Maqueta | Implementado | Por qué |
| --- | --- | --- |
| Chip «Servicios» | Oculto | Servicios llegan en I-7. |
| «5 equipos · 5 IMEI registrados» | «n equipos» (disponibles) · «n IMEI registrados» (los que siguen en el negocio: disponibles, apartados, averiados y en proveedor) · «n apartados» | La maqueta no distingue apartados; un vendido o dado de baja ya no está en el negocio. |
| Pestañas Variantes, Existencias, Ficha, Movimientos | «Equipos» en lugar de «Existencias» para productos por unidad | Sus existencias son equipos; las entradas y salidas manuales no aplican (`UNIT_TRACKED`). |
| «Guardar cambios» al pie de la ficha | Sin cambios respecto a I-3 | Cada bloque guarda con su versión. |
| La maqueta no muestra Vender, Pedidos ni el detalle de la venta con equipos | Hojas y chips con el estilo de R5 | Sin maqueta propia; siguen los componentes de Vender y Historial. |

#### Interpretaciones

1. **Conversión de pedidos sin cambiar su API:** los pedidos privados no traen el artículo de inventario de cada línea; el primer envío confirmado sin equipos recibe `UNITS_REQUIRED` (con artículos y cantidades) y la hoja se abre con esos datos. No se crea nada en ese primer envío.
2. **Líneas de Vender sin tipo** (un borrador abierto desde Historial): el tipo se lee de `GET /inventory/items` antes de confirmar.
3. **Equipos elegidos en Vender** viven en el ticket del navegador, no en el borrador del servidor (que solo guarda cantidades); al restar una unidad se suelta el último equipo elegido.
4. **El selector** muestra los 50 equipos disponibles más recientes por línea; los demás se eligen escaneando su IMEI en el buscador de Vender.
5. **Devolución de una línea anterior:** se envía primero con cantidades; si el servidor responde `UNITS_REQUIRED` con `legacy`, el formulario pasa a pedir un IMEI por equipo devuelto, con su estado (revendible o dañado) prellenado desde las cantidades.
6. **Reposición del proveedor:** se hace de un equipo a la vez; el equipo nuevo hereda la condición y el costo del anterior (regla de la API).
7. **Pérdida antes de dar de baja:** la suma del costo de cada equipo o, si no tiene, del costo de referencia; los que no tienen ninguno se cuentan aparte.
8. **IMEI y costo:** solo en el panel privado; el detalle de la venta muestra IMEI y serial, nunca el costo del equipo.

#### Pruebas

- `scripts/verify-inventory-units-ui.mjs` (en `npm test`): Luhn, filas de escaneo, validadores, líneas de Vender, devoluciones, errores en español y la conversión de pedidos.
- `npm.cmd run test:units-browser` (nuevo, 11 bloques): crear un producto por unidad, registrar equipos (escaneo, repetido, Luhn, IMEI tomado), la pestaña Equipos, averiados por equipo y la reposición, la conversión con un rechazo, buscar por IMEI, Vender (escanear, selector y `UNIT_NOT_AVAILABLE`), un pedido con equipos, la devolución por equipo y la de una venta anterior, y móvil a 375 px.
- `test:inventory-browser` espera ahora los chips «Celulares» y «Accesorios» y el buscador con IMEI.

### 9.7 I-6 implementada (garantías vendidas y reclamos)

Implementada el 04/12/2026 en la rama `i-6`, sobre `main` en `c83c9de` (I-5b publicada). **Una migración aditiva**, `20261204100000_warranties`, que el dueño aplica con el [runbook](despliegue-i-6.md) antes del push. **Sin relleno:** las ventas entregadas antes de I-6 no tienen garantía registrada. Ensayo: `npm.cmd run test:warranties-postgres`.

Código: `src/services/warranties.ts` (fechas, vigencia, mensajes), `src/services/warranty.service.ts` (garantía al entregar, reclamos) y sus rutas en `sales.routes.ts`; en el frontend `components/history/WarrantyClaims.tsx` y `lib/warranty-ui.mjs`.

#### Esquema

| Objeto | Qué hace |
| --- | --- |
| Tipo `WarrantyClaimStatus` | `OPEN`, `EXCHANGED`, `REJECTED`, `CLOSED` e `IN_SERVICE` (reservado para F4). |
| `sale_line_warranties` | Una fila por línea entregada (por cantidad) o por equipo (por IMEI): días, inicio (el día de Bogotá de la entrega) y fin (inicio + días). Se escribe en la transacción de la entrega con los días de la variante en ese momento. Inmutable. Un equipo entregado en cambio recibe una fila con las fechas originales (`claimId`, `replacesWarrantyId`). CHECK: días 1 a 3650 y fin = inicio + días. Índices únicos parciales: una por línea o una por equipo de la línea. |
| `warranty_claims` | Venta, línea, equipo opcional, garantía reclamada (nula si no había), motivo del cliente, fuera de plazo con su motivo, estado, resolución con motivo, equipo entregado en cambio, actor y fechas. Transiciones `OPEN` → `EXCHANGED`/`REJECTED` (`IN_SERVICE` con F4) → `CLOSED`, con versión por cambio de estado; la apertura no cambia nunca. Un reclamo en curso por línea o por equipo (índice único parcial). |
| `warranty_claim_events` | Historial inmutable: un evento por versión, sin huecos (comprobado al confirmar), de qué estado a cuál, acción, motivo, operación y actor. |
| `inventory_movements.warrantyClaimId` y origen `WARRANTY` | Un cambio son dos movimientos enlazados a su reclamo: lo devuelto `IN` al cubo averiado y lo entregado `OUT` del disponible. Nunca una venta ni dinero. |
| CHECK sustituidas | Origen y referencias del libro (`WARRANTY` exige su reclamo y nada de venta ni lote), cubo (el `IN` de garantía entra a averiado), acciones de equipos (`WARRANTY_RETURN`, `WARRANTY_EXCHANGE`) y equipos de venta (`WARRANTY_EXCHANGED`, sin devolución). |

#### API

Bajo el bloqueo único por cuenta: `lockAccountForMoney` → recibo (`compatibility_operations`, `resourceKind` `WARRANTY_CLAIM_*`) → venta `FOR UPDATE` → reclamo `FOR UPDATE` → artículo → equipos; una transacción, idempotente. Responden `{ result: { result: { claim }, idempotent } }`.

| Ruta | Entrada | Errores |
| --- | --- | --- |
| `POST /sales/:id/claims` (nueva) | `saleLineId`, `unitId` (celulares), `customerReason`, `confirmOutOfWarranty?`, `outOfWarrantyReason?` | 404 `NOT_FOUND`, `CLAIM_LINE_NOT_FOUND`, `CLAIM_UNIT_NOT_IN_SALE`; 400 `CLAIM_UNIT_REQUIRED`; 409 `CLAIM_SALE_NOT_DELIVERED`, `CLAIM_LINE_RETURNED`, `CLAIM_ALREADY_OPEN`, `OUT_OF_WARRANTY_CONFIRMATION_REQUIRED` (con `endsOn`) |
| `POST /sales/:id/claims/:claimId/exchange` (nueva) | `expectedVersion`, `replacementUnitId` (celulares), `reason?` | 404 `CLAIM_NOT_FOUND`, `REPLACEMENT_UNIT_NOT_FOUND`; 400 `REPLACEMENT_UNIT_REQUIRED`; 409 `CLAIM_NOT_OPEN`, `CLAIM_VERSION_CONFLICT`, `REPLACEMENT_UNIT_NOT_AVAILABLE`, `EXCHANGE_NO_STOCK`, `CLAIM_UNIT_CHANGED`, `CLAIM_LINE_RETURNED` |
| `POST /sales/:id/claims/:claimId/reject` (nueva) | `expectedVersion`, `reason` (3 a 300) | 404; 409 `CLAIM_NOT_OPEN`, `CLAIM_VERSION_CONFLICT` |
| `POST /sales/:id/claims/:claimId/close` (nueva) | `expectedVersion`, `reason?` | 404; 409 `CLAIM_NOT_RESOLVED`, `CLAIM_VERSION_CONFLICT` |
| `POST /sales/:id/confirm` con entrega y `POST /sales/:id/deliver` (cambian) | — | Escriben la garantía de cada línea o equipo con días > 0 |
| `GET /sales/:id` (cambia) | — | + `lines[].warranties`, `warrantyClaims` con su historial |
| `GET /sales` (cambia) | `claim=open` | Solo las ventas con un reclamo en curso; + `lines[].warranties` |
| `GET /inventory/units/lookup` (cambia) | — | + `unit.warranty` (`saleId`, `days`, `startsOn`, `endsOn`, `inWarranty`, `today`) |

Todos los códigos llevan su mensaje en español (`WARRANTY_ERRORS`, y en el frontend `sales-ui.mjs`); `IDEMPOTENCY_CONFLICT` igual que en el resto.

#### Interfaz

- **Detalle de la venta:** bajo cada línea por cantidad «En garantía hasta dd/mm/aaaa», «Garantía vencida (dd/mm/aaaa)» o «Sin garantía»; en un celular, junto a cada IMEI. «Garantía y reclamos»: «Reclamo de garantía» (producto, motivo y, fuera de plazo, el aviso, la confirmación y su motivo), y cada reclamo con su estado, su historial, «Cambiar por otro igual» (un celular abre el selector de equipos de I-5b), «Rechazar» con motivo y «Cerrar reclamo». «Enviar a servicio técnico» va oculto hasta F4.
- **Historial:** «Con reclamo abierto» en el filtro de estado.
- **Inventario:** un IMEI vendido encontrado en el buscador muestra «Vendido · En garantía hasta…» y «Ver la venta».

#### Interpretaciones

1. **Un equipo o una unidad por reclamo:** un reclamo de una línea por cantidad cambia una unidad; si el cliente trae varias, se abren varios reclamos, uno después de cerrar o resolver el anterior (un reclamo en curso por línea o equipo).
2. **Fuera de plazo** incluye la garantía vencida y la que no se registró (ventas anteriores a I-6 o variantes con 0 días); se registra con `outOfWarranty` y su motivo.
3. **El último día cubre:** en garantía mientras el día de Bogotá de hoy sea igual o anterior al fin.
4. **La garantía de una entrega** usa los días de la variante en ese momento; cambiarlos después no altera lo ya vendido.
5. **El equipo devuelto en un cambio** sale de la línea (`WARRANTY_EXCHANGED`) y el nuevo entra a ella: una devolución posterior de la venta devuelve el equipo nuevo.
6. **Cambio por cantidad:** lo devuelto entra al cubo averiado y lo entregado sale del disponible; el costo de la venta no cambia. Sin existencias, `EXCHANGE_NO_STOCK` y no se escribe nada.
7. **El motivo del cambio es opcional** («Cambio por garantía» por defecto); el del rechazo es obligatorio. Cerrar no exige motivo.
8. **Venta parcialmente devuelta:** admite reclamos mientras la línea tenga unidades sin devolver; una venta cancelada o devuelta completa, no.
9. **Garantías y reclamos** viven solo en el panel privado; la tienda y los pedidos no los muestran.

#### Pruebas

- API: `warranties.test.ts` (fechas de Bogotá, vigencia, cuerpos y mensajes) y los dobles de ventas con las garantías.
- `test:warranties-postgres` (nuevo, 16 etapas): ver [estado](estado.md).
- Frontend: `verify-warranty-ui.mjs` (en `npm test`) y `npm.cmd run test:warranty-browser` (nuevo, 7 bloques, 1440 y 375 px).

### 9.8 I-7 implementada (Vender con variantes, categorías, escáner y servicios)

Implementada el 03/12/2026 en la rama `i-7`, sobre `main` en `e9d98a0` (I-6 publicada). **Una migración aditiva**, `20261205100000_service_lines`, que el dueño aplica con el [runbook](despliegue-i-7.md) antes del push. **Sin relleno:** no hay servicios antes de esta fase y las líneas anteriores quedan con `listPrice` nulo. Ensayo: `npm.cmd run test:services-postgres`.

Código: `src/services/sale-customer.ts` (precio del servicio en el borrador), `src/services/sale.service.ts` (confirmar, entregar, cancelar, devolver y convertir pedidos sin existencias para servicios), `src/repositories/inventory-v2.repository.ts` e `inventory.repository.ts`; en el frontend `components/sell/` (`ProductGrid`, `SellPanel`, `useSellDraft`), `lib/sell-catalog.mjs` y `components/inventory-v2/`.

#### Esquema

| Objeto | Qué hace |
| --- | --- |
| `"SaleLine"."listPrice"` (BIGINT, nula) | El precio de lista copiado de los términos comerciales del servicio al poner su precio en el borrador. El precio cobrado sigue en `unitPrice`. Nula en los productos, que conservan su precio fijo y su descuento. |
| CHECK `SaleLine_list_price_check` | Con `listPrice`, ese precio y `unitPrice` son enteros de 0 a 1e12. |
| `inventory_movement_unit_guard()` (sustituida) | Rechaza cualquier movimiento de una variante `SERVICE` (`INVENTORY_SERVICE_NO_STOCK`). Las reglas de I-5a (UNIT exige su equipo; los demás no llevan equipo) no cambian. |
| `inventory_unit_counters_check()` (sustituida, al confirmar) | Una variante `SERVICE` tiene sus tres contadores en 0. Las reglas de I-5a no cambian. |

La API publicada antes de I-7 funciona con el esquema nuevo: inserta líneas sin `listPrice` y no puede crear servicios.

#### API

| Ruta | Cambio | Errores |
| --- | --- | --- |
| `PATCH /sales/:id` | `lines[].unitPrice` opcional (cadena de dígitos): solo en un servicio, es el precio cobrado y la línea guarda `listPrice`. Sin `unitPrice`, el servicio cobra su precio de lista | 400 `PRICE_NOT_EDITABLE` (en un producto), `SERVICE_PRICE_OUT_OF_RANGE` (más de 1e12) |
| `GET /sales`, `GET /sales/:id` y las respuestas de venta | `lines[].listPrice` (nulo salvo en servicios) | — |
| `POST /sales/:id/confirm`, `/deliver`, `/cancel`, `/returns` y `POST /orders/:id/convert-to-sale` | Un servicio no exige ni mueve existencias. El dinero se cobra, se cancela y se devuelve como en cualquier venta; la garantía de entrega sigue la regla de I-6 (solo con días > 0) | — |
| `POST /inventory/products` | `kind: SERVICE`: un servicio sin existencias con su precio de lista; `POST /inventory/products/:id/variants` acepta variantes de un servicio | — |
| `GET /inventory/products` y `GET /inventory/summary` | `kind=SERVICE` filtra los servicios; un servicio nunca cuenta en `lowStock` ni en `outOfStock` | — |
| `GET /inventory/search` | Cada grupo trae `kind`; cada variante, `minimumStock` | — |
| Movimientos y lotes (`POST /inventory/items/:id/movements`, lotes de inventario) | Rechazan un servicio | 409 `SERVICE_NO_STOCK` |
| Acciones de cubos y conversión a IMEI | Siguen sin aplicar a un servicio | 409 `KIND_NOT_SUPPORTED` («Esa acción no aplica a este tipo de producto.») |

Todos los códigos nuevos llevan su mensaje en español en las rutas y en el frontend.

#### Interfaz

- **Vender:** una tarjeta por referencia con su foto (`imageUrl`) y su rango de precio. Con varias variantes, «Elegir diseño» abre las fichas «diseño · precio · disponibles» y un toque agrega esa variante; con una sola, + la agrega directamente. Chips de categoría («Todos» y las del dueño). El buscador usa `GET /inventory/search` y, con Enter, un código exacto (código de barras, SKU o IMEI) agrega su variante o su equipo sin más clics. Un servicio en el ticket muestra «Precio cobrado (c/u)» editable con «Precio de lista $ X» y se vende en cualquier cantidad.
- **Inventario:** «Servicio» al agregar un producto, el chip «Servicios» y una ficha sin existencias («Sin existencias» y la pastilla «Servicio» en la lista).
- **Compatibilidad:** con una API sin `GET /inventory/products`, Vender vuelve a `GET /inventory/items`.

Detalle visual: [diseño, I-7](diseno/README.md#vender-con-variantes-categorías-escáner-y-servicios-i-7).

#### Interpretaciones

1. **El precio editable vive solo en el borrador:** la línea del servicio guarda el precio cobrado (`unitPrice`) y el de lista (`listPrice`) al editar el borrador; confirmar comprueba la versión de los términos como siempre y no recalcula el precio cobrado.
2. **El descuento por unidad sigue disponible** en un servicio y nunca puede superar el precio cobrado; el total sigue siendo del servidor.
3. **Un servicio nunca lleva movimientos**; cancelar o devolver una venta con servicios solo mueve el dinero. Si el dueño le pone días de garantía (la garantía de una reparación), la entrega la registra como en I-6. Su reclamo se puede abrir, rechazar y cerrar, pero «Cambiar por otro igual» responde `EXCHANGE_NO_STOCK` sin escribir nada: rehacer un servicio corresponde a F4 (servicio técnico).
4. **«Sin existencias»:** un servicio admite variantes (por ejemplo, por modelo de equipo), pero ninguna tiene existencias, cubos, equipos ni lotes; la base de datos lo garantiza aunque falle la API.
5. **Los chips de categoría** son las categorías del dueño (las de Inventario), no los tipos fijos de la maqueta; «Todos» quita el filtro. Al buscar, la categoría elegida filtra los grupos de la búsqueda en el navegador.
6. **El lector** es el mismo buscador: el Enter que envía un lector, o el que pulsa una persona, busca un código exacto. Un texto que no es un código exacto se queda filtrando la rejilla.
7. **Un IMEI exacto** pasa por la búsqueda de equipos de I-5b, que comprueba que el equipo está disponible y no está ya en el ticket.
8. **Un precio de 0 es válido** para un servicio (por ejemplo, una revisión gratis).

#### Pruebas

- API: los dobles de ventas con `listPrice`, el esquema de `kind` (SERVICE válido, BUNDLE no) y las rutas.
- `test:services-postgres` (nuevo, 11 etapas): ver [estado](estado.md).
- Frontend: `verify-sell-catalog.mjs` (en `npm test`), `npm.cmd run test:sell-v2-browser` (nuevo, 9 bloques, 1440 y 375 px) y `test:inventory-browser` (alta de un servicio).

Catálogo (R6 + F1f, incluidas las columnas de oferta en los términos comerciales y su activación a la vez en Vender y la tienda, el retiro de sobrescrituras y ofertas del catálogo, el asistente de productos solo del catálogo y el precio en `BigInt`) va después de I-3. Servicio técnico (F4) después de I-6.

### 9.9 Ofertas de la variante (Catálogo, C-3)

Reglas en el [contrato del Catálogo, 4.2 y 4.3](catalog-contract.md). Sin migración. La pantalla es de C-5 (9.10).

| Ruta | Cuerpo | Respuesta (`result`) | Errores propios |
| --- | --- | --- | --- |
| `PUT /inventory/variants/:id/offer` (nueva) | `operationId`, `requestId?`, `expectedTermsVersion`, `price` (cadena, mayor que 0), `startsOn`, `endsOn` (`AAAA-MM-DD`, incluidos) | `itemId`, `termsVersion`, `listPrice`, `currentPrice`, `offerApplied`, `offer` (`price`, `startsOn`, `endsOn`, `status`) | 400 `OFFER_DATES_INVALID`; 404 `VARIANT_NOT_FOUND`; 409 `OFFER_NOT_BELOW_LIST_PRICE`, `OFFER_LIST_PRICE_REQUIRED`, `TERMS_VERSION_CONFLICT`, `IDEMPOTENCY_CONFLICT` |
| `POST /inventory/variants/:id/offer/remove` (nueva) | `operationId`, `requestId?`, `expectedTermsVersion` | Igual, con `offer: null`. Sin oferta responde lo mismo y no cambia nada | 404 `VARIANT_NOT_FOUND`; 409 `OFFER_LIST_PRICE_REQUIRED`, `TERMS_VERSION_CONFLICT`, `IDEMPOTENCY_CONFLICT` |

- Las dos toman el bloqueo de dinero de la cuenta, el de identidad, el recibo y la variante `FOR UPDATE`. Cambiar la oferta sube `termsVersion`, como el precio. Repetir una operación devuelve la respuesta guardada, con el `status` de ese momento.
- Bajar el precio de lista con una oferta activa se permite por cualquier vía: la oferta queda `PAUSED` y vuelve a `ACTIVE` si el precio sube y sigue en fecha.
- **Lecturas:** cada variante de `GET /products`, `GET /products/:id`, `GET /search` y de las respuestas de escritura añade `currentPrice`, `offerApplied` y `offer`; `price` sigue siendo el de lista. El resumen de la referencia añade `minCurrentPrice` y `maxCurrentPrice`. `POST /prices`, `GET /items`, `PATCH /items/:id` y `GET` y `PUT /items/:id/commercial-terms` añaden los mismos tres campos. Los planes de los lotes y la hoja no cambian.

### 9.10 Mostrar en la tienda (Catálogo, C-5)

Reglas en el [contrato del Catálogo, 4.4](catalog-contract.md). Sin migración.

| Ruta | Cuerpo | Respuesta (`result`) | Errores propios |
| --- | --- | --- | --- |
| `POST /inventory/products/store-visibility` (nueva) | `operationId`, `requestId?`, `productIds` (1 a 100, sin repetir), `storeHidden` | `products[]` (`id`, `store`, `variants[]` con `id` y `store`) y `changed` | 400 con más de 100 o repetidos; 404 `PRODUCT_NOT_FOUND`; 409 `IDEMPOTENCY_CONFLICT` |
| `GET /inventory/products` | Parámetro nuevo `store`: `visible`, `hidden` o `missing` | Igual | 400 con otro valor |

- Una referencia ajena o inexistente da 404 y no cambia ninguna del lote. Poner el valor que ya tenía no es un error (`changed` no la cuenta).
- La visibilidad no es dinero ni existencias: no toma el bloqueo de dinero, no pide `version` ni la cambia. Usa los recibos de siempre.
- **Lecturas:** cada referencia de la lista, de la ficha y de las respuestas de escritura añade `store: { visible, reasons }`; cada variante, `store: { eligible, reasons }`. Motivos: `HIDDEN`, `NO_PHOTO`, `NO_PRICE`, `SERVICE`, `ARCHIVED`, `CATEGORY_HIDDEN`. `GET /search` no cambia.

**Pantalla**
- **Lista:** etiqueta «En tienda» o el primer motivo, tres filtros, «Seleccionar esta página» y las acciones «Mostrar en tienda» y «Ocultar de la tienda». Los servicios elegidos no se envían, y el aviso lo dice.
- **Ficha:** interruptor con el motivo. En la pestaña Ficha, la sección **Oferta** de la variante elegida: precio, fechas (las dos incluidas, en Bogotá), «Guardar» y «Quitar oferta».
- **Estados de la oferta:** «Activa (hasta dd/mm)», «Programada (desde dd/mm)», «Vencida» y «En pausa: el precio de lista es igual o menor que la oferta». El año solo aparece si no es el actual.
- **Aviso de pausa:** al escribir un precio de lista igual o menor que una oferta activa o programada, antes de guardar, y en la vista previa del precio masivo, por fila y en total. No bloquea.
- **Con una API anterior a C-5** no salen las etiquetas, los filtros, las acciones, el interruptor ni la sección Oferta.

Pruebas: `npm.cmd run test:store-visibility-postgres` (API) y `npm.cmd run test:store-offers-browser` (frontend).

### 9.11 I-8b implementada (alta rápida con variantes, SKU automático y edición masiva)

Implementada el 09/12/2026 en la rama `i-8b`, sobre `c-8b-docs` (`6fc7916`, sobre `main` en `3dbab4b`). **Sin migración.** Las fotos generales de la referencia (I-8a) quedan para la fase siguiente. Ensayo: `npm.cmd run test:quick-create-postgres`.

Código: `src/services/inventory-sku.ts` (SKU automático), `src/schemas/inventory-v2.schema.ts`, `src/repositories/inventory-v2.repository.ts` (`insertQuickVariants`, `quickCreateProduct`, `addVariants`, `suggestSkus`, `bulkPrice`) y `src/routes/inventory-v2.routes.ts`; en el frontend `components/inventory-v2/quick.tsx`, `lib/inventory-quick-ui.mjs` y el diálogo de edición masiva de `components/inventory-v2/dialogs.tsx`.

#### Rutas

| Ruta | Cuerpo | Respuesta (`result`) | Errores propios |
| --- | --- | --- | --- |
| `POST /inventory/products/quick` (nueva) | `operationId`, `requestId?`, `product` (`name`, `kind` = `QUANTITY` por defecto, `UNIT` o `SERVICE`, `categoryId?`, `brand?`, `description?`) y `variants` (1 a 50; **1 a 100 desde I-9**, 9.14): los campos de una variante (`sku`, `barcode?`, `attributes`, `condition`, `minimumStock`, `warrantyDays?`, `price?`, `cost?`) más `initialStock` (entero, 0 por defecto) | `product` (la ficha completa), `variantIds` (en el orden enviado), `entries` (`variantId`, `sku`, `quantity`, `unitCost`) y `totals` (`variants`, `stock`, `valueAtCost`, `entriesWithoutCost`) | 400 `VARIANT_LIMIT` (`max`: 50; 100 desde I-9), `VARIANT_REPEATED` (`names`), `SKU_REPEATED` (`skus`), `BARCODE_REPEATED` (`barcodes`), `STOCK_NOT_ALLOWED`; 404 `CATEGORY_NOT_FOUND`; 409 `SKU_TAKEN` (`skus`), `BARCODE_TAKEN` (`barcodes`), `IDEMPOTENCY_CONFLICT` |
| `POST /inventory/products/:id/variants/bulk` (nueva) | `operationId`, `requestId?` y `variants` (1 a 50; 100 desde I-9), como la anterior | Igual | Los mismos, más 404 `PRODUCT_NOT_FOUND` (también si la referencia es de otra cuenta) y 409 `PRODUCT_ARCHIVED` |
| `POST /inventory/skus/suggest` (nueva, lectura) | `name` y `rows` (1 a 50; 100 desde I-9): `attributes` y `sku` (nulo para pedir uno) | `rows[]`: `sku`, `generated`, `available` y `reason` (`TAKEN`, `REPEATED` o nulo) | 400 con un cuerpo no válido |
| `POST /inventory/prices` (ampliada) | Como en 9.2, más `cost` (cadena o nulo) y `minimumStock` opcionales; `change` pasa a ser opcional; cada elemento de `items` acepta `expectedDataVersion`, obligatorio en todos si se envía `minimumStock` | Cada elemento añade `previousCost`, `cost`, `minimumStock` y `dataVersion`; `changed` cuenta las variantes con precio, costo o mínimo distintos | 400 sin ningún cambio, o un mínimo para un servicio (`STOCK_NOT_ALLOWED`); 409 `VERSION_CONFLICT` (`itemIds`), `COST_NEEDS_PRICE` (`itemIds`) |

- **Todo o nada.** Las dos rutas de creación hacen todo en una transacción con el orden de [Agents.md](../Agents.md): bloqueo de dinero de la cuenta, identidad, recibo (`INVENTORY_PRODUCT_QUICK_CREATE` o `INVENTORY_VARIANTS_QUICK_CREATE`), la referencia `FOR UPDATE` (al agregar) y las filas nuevas. Si una fila falla, no queda nada. Repetir la operación devuelve la respuesta guardada.
- **El servidor recalcula.** Los precios y costos son enteros válidos; el costo necesita precio; el nombre de cada variante sale de la referencia y sus atributos, y dos variantes con el mismo nombre se rechazan, también frente a las que ya tiene la referencia. Las ofertas no se tocan.
- **Por tipo.** `QUANTITY`: cada fila con `initialStock` > 0 crea un movimiento `IN` con motivo «Alta inicial» (uno por variante, con su clave). `UNIT`: sin stock inicial; los equipos se registran después con «Registrar IMEI» (9.5). `SERVICE`: sin stock ni mínimo. Lo contrario da `STOCK_NOT_ALLOWED`.
- **Costo del stock inicial (decisión del dueño, opción A, 09/12/2026).** Sin migración: el costo es el de referencia de la variante (`item_commercial_terms.cost`) y el recibo guarda por entrada la cantidad y ese costo (`entries`). El movimiento no guarda costo: `inventory_movements` no tiene columna para eso y `lossUnitCost` está limitado a las bajas. Queda como deuda de F2c (ver [estado](estado.md)). **Resuelto en F2c-2b:** el movimiento guarda el costo de cada unidad, el total y el costo antes y después ([9.23](#923-f2c-2b-las-entradas-con-costo-promedian)).
- **Edición masiva.** Cambiar precio, costo o ambos crea una versión nueva de los términos por variante (`termsVersion`), como el precio masivo de 9.2; el mínimo sube `dataVersion`. Con la versión vieja de alguna variante no se aplica nada. El aviso de ofertas en pausa (C-5, 9.10) sigue igual. Un cuerpo con solo `change` responde como antes.

#### SKU automático

- **Base:** el código del nombre y el de cada valor, unidos con guiones, sin tildes y en mayúsculas, hasta 80 caracteres.
  - **Nombre:** 3 letras de la primera palabra y 2 de las demás; una palabra con cifras va entera (hasta 5); 12 como máximo. Sin letras queda `SKU`.
  - **Valor:** si es una palabra, sus 4 primeras letras; si son varias, 3 de la primera y 1 de cada una de las demás; las palabras con cifras van enteras; 6 como máximo.
  - Ejemplos: «Vidrio templado 9H» con «iPhone 13» y «Mate» da `VIDTE9H-IPH13-MATE`; «Funda silicona» con «Verde» da `FUNSI-VERD`.
- **Único por cuenta:** si la base ya existe (sin distinguir mayúsculas) o se repite en la lista, se añade `-2`, `-3`… La consulta usa una sola lectura de los SKU de la cuenta que pueden chocar.
- **Editable:** un SKU escrito a mano se respeta; la sugerencia lo marca si ya existe (`TAKEN`) o se repite (`REPEATED`). Al guardar, el servidor lo comprueba otra vez dentro de la transacción.

#### Pantalla

- **«Agregar producto»** abre «Nuevo producto»:
  - tipo, nombre, categoría, marca, descripción y fotos;
  - valores para todas: precio, costo, stock mínimo, stock inicial, garantía y condición;
  - variantes rápidas: hasta 3 atributos con valores separados por coma o por línea, con todas las combinaciones (hasta 50; 100 desde I-9, que la deja como modo avanzado);
  - tabla editable por fila (precio, costo, mínimo, stock inicial, SKU y código de barras), con la opción de quitar filas y volver a mostrarlas;
  - resumen: variantes, unidades que entran, filas sin costo y valor a costo.
- **Valores comunes (opción A: se copian, no se heredan).** Un cambio va a las filas que no se tocaron en ese campo. Si alguna fila tiene otro valor escrito a mano, pregunta «A todas las filas» o «Solo a las que no toqué».
- **Fotos sin I-8a** (sustituido por I-8a, 9.12). Se suben a la primera variante y la primera queda como foto de la referencia (`primaryImageId`, con `PATCH /inventory/products/:id`), que la tienda usa para todas las variantes sin foto propia. El formulario avisa: «Las fotos generales para todas las variantes llegan en la próxima fase». Si la subida falla, el producto queda creado y el mensaje lo dice.
- **«Agregar variantes»** en la ficha: el mismo formulario con los atributos de la referencia y «Copiar valores de…» (precio, costo, mínimo, garantía y condición de la variante elegida; stock inicial 0). Sustituye al formulario de una sola variante.
- **«Editar precio, costo o mínimo»** sustituye a «Cambiar precio»: campos vacíos no cambian, y la vista previa muestra cada columna que cambia.

#### Despliegue simultáneo

- **API nueva con el panel anterior:** sin cambios. Las rutas de antes (`POST /products`, `POST /products/:id/variants` y `POST /prices` con solo `change`) siguen iguales.
- **Panel nuevo con la API anterior (mientras Render termina):**
  - crear o agregar variantes responde 404, que el panel muestra en español sin crear nada;
  - la sugerencia de SKU falla en silencio y el SKU se escribe a mano;
  - una edición masiva con costo o mínimo responde 400; solo con precio funciona.

  Es transitorio: dura hasta que la API nueva esté publicada.

Pruebas: `npm.cmd run test:quick-create-postgres` (API, 11 etapas), `src/services/inventory-sku.test.ts`, `scripts/verify-inventory-quick-ui.mjs` (en `npm test` del frontend), `test:inventory-browser`, `test:units-browser` y `test:inventory-e2e`.

### 9.12 I-8a implementada (fotos para todas las variantes)

Implementada el 10/12/2026 en la rama `i-8a`, sobre `main` (`299b33e`, con I-8b publicada). **Con migración aditiva** `20261210100000_inventory_product_images`: runbook en [`despliegue-i-8a.md`](despliegue-i-8a.md) y consulta previa de solo lectura en [`sql/verify-i-8a-preflight.sql`](sql/verify-i-8a-preflight.sql). Ensayos: `test:i-8a-migration-postgres` y `test:product-images-postgres`.

Código: `src/services/inventory-photos.ts` (la regla única), `src/services/store-eligibility.ts`, `src/repositories/inventory-v2.repository.ts` y `src/routes/inventory-v2.routes.ts`; en el frontend `components/inventory-v2/photos.tsx` y `lib/inventory-v2-ui.mjs` (`cardPhoto`, `photoImpactText`).

#### Modelo

- **`inventory_product_images`:** las fotos generales de una referencia, hasta **8**, con orden (`position` 0 a 7). **La principal es siempre la primera**: ordenar y «Hacer principal» son la misma operación.
- La base lo garantiza: una sola principal por referencia (índice único parcial), el mismo archivo una sola vez por referencia, la novena foto rechazada (trigger) y la referencia siempre de la misma cuenta (FK por `(productId, ownerId)`).
- Las fotos de cada variante siguen en `InventoryItemImage`. Desde I-8c, hasta 8 por variante, comprobado por la API (9.13).
- **`inventory_products.primaryImageId`** se queda en la base, pero ningún código lo lee ni lo escribe. La migración copió cada una a una foto general principal con el mismo archivo. Retirarla es deuda (runbook, «Deuda»).

#### Regla de las fotos (una sola función, `inventory-photos.ts`)

- `variantPhotos(referencia, variante)`: las fotos propias de la variante; si no tiene, las generales. **Nunca se mezclan.** Devuelve también el origen: `VARIANT`, `GENERAL` o `NONE`.
- `cardPhoto(referencia, variantes)`: la principal general; si no hay, la principal de la primera variante (de las que están en la tienda) con foto.
- **C-10:** la página del producto muestra esa misma foto mientras no se elige una variante, también cuando todas tienen foto propia y ninguna usa la general. La lista de Vender lee `cardImage`, como Inventario.
- La usan la elegibilidad de la tienda (`NO_PHOTO` = origen `NONE`), la API pública (fotos de cada variante y de la tarjeta), la lista y la ficha de Inventario, la búsqueda de Vender y la vista previa de Catálogo.
- Consecuencia: **una variante sin fotos propias entra en la tienda si la referencia tiene una foto general**, y sale al quitar la última.

#### Rutas (todas filtradas por la cuenta; una referencia o variante de otra cuenta responde 404)

Las escrituras llevan `operationId` (y `requestId?`), guardan recibo con el orden de [Agents.md](../Agents.md) (bloqueo de la cuenta, identidad, recibo y la referencia `FOR UPDATE`), suben la `version` de la referencia y responden `{ result: { result, idempotent } }` con la referencia completa. Una referencia archivada responde 409 `PRODUCT_ARCHIVED`.

| Ruta | Cuerpo | `result` | Errores propios |
| --- | --- | --- | --- |
| `POST /inventory/products/:id/images` | `multipart/form-data`: `image` (JPG, PNG o WebP de hasta 1,5 MB desde P-1, comprobado por su contenido), `thumbnail?` (P-1), `operationId`, `requestId?`, `alt?` (hasta 200) | `product`, `imageId` | 400 `IMAGE_REQUIRED`, 400 `IMAGE_INVALID`, 413 `IMAGE_TOO_LARGE` (P-1), 409 `IMAGE_LIMIT`, 503 `IMAGE_UPLOAD_FAILED` |
| `PUT /inventory/products/:id/images/order` | `imageIds`: la lista completa en el orden nuevo (la primera es la principal) | `product` | 409 `IMAGE_LIST_CHANGED` si la lista no es exactamente la actual |
| `POST /inventory/products/:id/images/:imageId/primary` | — | `product` | 404 `IMAGE_NOT_FOUND` |
| `GET /inventory/products/:id/images/:imageId/impact` (lectura) | — | `impact` | 404 `IMAGE_NOT_FOUND` |
| `POST /inventory/products/:id/images/:imageId/delete` | — | `product`, `impact` | 404 `IMAGE_NOT_FOUND` |
| `GET /inventory/variants/:id/images` (lectura) | — | `images[]`: `id`, `imageUrl`, `alt`, `position`, `isPrimary` (solo las propias) | 404 `VARIANT_NOT_FOUND` |
| `GET /inventory/variants/:id/images/:imageId/impact` (lectura) | — | `impact` | 404 `IMAGE_NOT_FOUND` |
| `POST /inventory/variants/:id/images/:imageId/delete` | — | `product`, `impact` | 404 `IMAGE_NOT_FOUND` |
| `POST /inventory/variants/:id/images/:imageId/promote` («Usar para todas») | — | `product`, `imageId` (la foto general) | 404 `IMAGE_NOT_FOUND`, 409 `IMAGE_LIMIT` |

- **`impact`:** `variantsWithoutPhoto` (variantes que se quedarían sin ninguna foto), `variantsLeavingStore` (de esas, las que hoy están en la tienda) y `referenceLeavesStore`. Lo calcula el servidor con la regla de arriba; el panel lo muestra antes de confirmar («2 variantes se quedan sin foto y el producto sale de la tienda.»).
- **Subir:** la ruta sube el archivo a `<cuenta>/inventory/products/<referencia>/<uuid>.<ext>` y después guarda la fila. El hash del recibo incluye el `alt` y el sha-256 del archivo, nunca la ruta. Si la escritura falla, o si es una repetición (misma operación y mismo archivo), la ruta borra el archivo nuevo; la repetición responde la foto guardada la primera vez. La misma operación con otro archivo da 409 `IDEMPOTENCY_CONFLICT`.
- **«Usar para todas»** mueve la foto de la variante al final de las generales **con el mismo archivo**, sin subir ni copiar nada. Si es la primera general, queda como principal. Si el archivo ya estaba entre las generales, no se repite.
- **Borrar y archivos compartidos (regla de C-1b):** al quitar una foto, general o de variante, el archivo solo va a la cola de limpieza si **ninguna** fila lo usa (fotos generales, fotos de variante ni catálogo antiguo). La cola lo vuelve a comprobar antes de borrarlo.
- **Subir u ordenar fotos de una variante** sigue con las rutas publicadas (`POST /inventory/items/:id/images`, `PATCH /inventory/images/:id/primary`), que no cambian.
- **Errores en español:** `IMAGE_LIMIT` «Ya tiene 8 fotos» (desde I-8c, también para las fotos propias de una variante), `IMAGE_LIST_CHANGED` «Las fotos cambiaron», `IMAGE_INVALID` «La foto debe ser JPG, PNG o WebP.», `IMAGE_TOO_LARGE` «La foto pesa más de 1,5 MB…» (P-1), `IMAGE_UPLOAD_FAILED` «No se pudo subir la foto»… Ningún código llega a la pantalla.

#### Lo que cambia en las respuestas

- **Referencia** (`GET /inventory/products`, `/:id` y toda escritura): `images[]` (generales, en orden, con `imageUrl` firmada), `cardImage` (`id`, `imageUrl`, `source` `GENERAL` o `VARIANT`) y `primaryImage` = la principal general (para el panel anterior).
- **Variante:** `imageUrl` es la primera foto que muestra (propia o general) y `photoSource` dice de dónde viene.
- **Búsqueda de Vender:** la foto del grupo es la de la tarjeta; la de cada variante, la que muestra.
- **API pública:** sin campos nuevos. Cada variante trae sus fotos (propias o generales) y la tarjeta la de `cardPhoto`. Solo viajan las URL de las fotos.
- **Compatibilidad:** `PATCH /inventory/products/:id` con `primaryImageId` (panel anterior) pone esa foto de la variante como foto general principal, con el mismo archivo; no escribe la columna. `null` no cambia nada.

#### Pantalla (Inventario → ficha → Ficha)

- **«Fotos para todas las variantes»:** «n de 8», la principal marcada, flechas para ordenar, «Hacer principal», «Quitar» con el aviso del servidor y «Subir fotos» (varias a la vez, una operación por archivo).
- **«Foto de la tarjeta en la tienda»:** la que usará la tienda y por qué («La foto principal de arriba», «La de la primera variante con foto» o «Sin foto: el producto no sale en la tienda»).
- **«Fotos de esta variante · <diseño>»:** sus fotos propias con «Usar para todas» y «Quitar» con aviso, y «Subir fotos de esta variante». Sin fotos propias dice que muestra las generales.
- **Lista de Inventario:** la miniatura es la de la tarjeta de la tienda.
- **Alta rápida (I-8b):** las fotos del formulario (hasta 8) se suben como fotos generales, en el orden elegido. Desaparece el aviso «Las fotos generales llegan en la próxima fase» y el `PATCH` de `primaryImageId`.
- Una referencia archivada muestra las fotos sin botones.

#### Cierre de cuenta y limpieza

- El cierre borra las fotos generales de la cuenta (`ownerId`) con el resto de su inventario; los archivos ya estaban dentro de `<cuenta>/inventory`, que el cierre recorre entero.
- La revisión de huérfanos de Storage cuenta las fotos generales como archivos en uso, y la ruta `inventory/products/<uuid>/…` es una ruta válida de la cola.

#### Despliegue simultáneo

Ver el runbook: **migración → push inmediato → API *Live***. La API nueva no funciona sin la tabla; la anterior convive con ella. Con el panel anterior y la API nueva todo sigue funcionando (shim de `primaryImageId`); con el panel nuevo y la API anterior, las rutas nuevas responden 404 y el panel lo explica sin cambiar nada.

Pruebas:
- API: `src/services/inventory-photos.test.ts` (la regla, la elegibilidad y el impacto) y `src/routes/inventory-v2.routes.test.ts` (subida, repetición y límite borran el archivo nuevo; contenido falso o GIF).
- PostgreSQL: `test:product-images-postgres` (10 etapas: subir, idempotencia, límite de 8, orden y principal, borrar con impacto y cola, «Usar para todas» sin copiar, archivo compartido, otra cuenta 404, la tienda, huérfanos) y `test:i-8a-migration-postgres`.
- Frontend: `scripts/verify-inventory-v2-ui.mjs`, `test:inventory-browser` (las dos secciones a 1440 y 375 px), `test:sell-v2-browser` (la foto propia de la variante en el ticket) y la comprobación de la tienda pública en `verify-ui-pilot.mjs --public-store` (la foto principal cambia con la variante).

### 9.13 I-8c implementada (ajustes de fotos y del alta rápida)

Implementada el 10/12/2026 en la rama `i-8c`, sobre `main` (`2e86001`, con I-8a publicada). **Sin migración.** Decisiones del dueño del 10/12/2026 sobre I-8a e I-8b.

- **Hasta 8 fotos propias por variante.** `POST /inventory/items/:id/images` responde 409 `IMAGE_LIMIT` («Esta variante ya tiene 8 fotos propias. Quita una antes de agregar otra.») con la variante llena. Se comprueba **antes de subir el archivo** y otra vez al guardar la fila, con el bloqueo de inventario de la cuenta (dos subidas a la vez no pasan las dos). Lo comprueba la API, no la base: una variante que ya tuviera más conserva sus fotos y solo se rechazan las nuevas. «Usar para todas» no cambia: mueve una foto de la variante a las generales. Constante `VARIANT_PHOTOS_MAX` en `src/services/inventory-photos.ts`.
  - Panel: «Fotos de esta variante» muestra «n de 8», rechaza antes de subir más archivos de los que caben y desactiva «Subir fotos» con 8 («Ya tiene 8 fotos»).
- **Texto alternativo generado, nunca pedido.** La tienda pública da a cada foto de una variante «producto · variante» (por ejemplo, «Forro iPhone 15 · Rojo»; sin nada que la distinga, solo el nombre del producto) y a la foto de la tarjeta el nombre del producto. Se calcula al responder, así que un cambio de nombre se refleja sin tocar las fotos; el `alt` guardado se ignora. El panel usa la misma regla (`photoAlt` en `lib/inventory-v2-ui.mjs`). Las rutas siguen aceptando `alt` para no romper un panel anterior, pero ninguna pantalla lo pide. Sin campos nuevos en la API pública.
- **Alta rápida (I-8b): costo obligatorio con stock inicial.** Una fila `QUANTITY` con `initialStock` > 0 y sin `cost` se rechaza con 400 `COST_REQUIRED` (`skus`: todas las filas afectadas, en mayúsculas), en `POST /inventory/products/quick` y en `POST /inventory/products/:id/variants/bulk`, sin crear nada. Un costo de 0 vale. Sin stock inicial, el costo sigue siendo opcional. `totals.entriesWithoutCost` se mantiene (siempre 0 en altas nuevas) por compatibilidad.
  - Panel: la fila marca «Con stock inicial, escribe el costo (puede ser 0).» antes de enviar; el campo común se llama «Costo (obligatorio con stock inicial)» en productos por cantidad.
- **Ya cumplido desde I-8b (sin cambios):** el stock inicial es un valor común que se copia a cada fila, y «Nuevo producto» / «Agregar variantes» sustituyen al formulario de una sola variante. Las rutas anteriores (`POST /products`, `POST /products/:id/variants`) siguen publicadas para el panel anterior.

#### Despliegue simultáneo

- **API nueva con el panel anterior:** una subida a una variante con 8 fotos responde `IMAGE_LIMIT`, que el panel anterior muestra en español como «Ya tiene 8 fotos generales» (el texto de I-8a; el de I-8c dice «Ya tiene 8 fotos»). Un alta rápida con stock y sin costo responde 400; el panel de I-8b la muestra como «Revisa los datos».
- **Panel nuevo con la API anterior:** el panel ya no envía filas con stock y sin costo ni más de 8 fotos por variante; nada depende de rutas nuevas.

Pruebas: `src/services/inventory-publication-image.test.ts` (la novena foto se rechaza antes de Storage), `test:quick-create-postgres` (etapa I-8c: `COST_REQUIRED` con todas las filas, también al agregar variantes; costo 0 válido), `test:product-images-postgres` (etapa I-8c del límite por variante; el texto alternativo en la tienda), `scripts/verify-inventory-quick-ui.mjs` y `test:inventory-browser`.

### 9.14 I-9 implementada (agregar muchas variantes como una lista simple)

Implementada el 11/12/2026 en la rama `i-9`, sobre `main` (`683277f`). **Sin migración.** Caso del dueño: «Forros Silicona» tiene 67 variantes («IP 17 Pro Max», «Redmi Note 13»…), cada una con su código (p. ej. `00228`) y su stock, todas con el mismo precio y costo. En I-8b, dos atributos con el mismo nombre se combinaban en una sola variante («ip 17 · ip 17 pro») cuando el dueño quería dos variantes separadas.

Código: `components/inventory-v2/quick-list.tsx` (la tabla), `components/inventory-v2/quick.tsx` (los dos modos) y `lib/inventory-quick-ui.mjs` (reglas puras: `parsePaste`, `pasteIntoList`, `listRequest`, `repeatedAttribute`…). En la API solo cambia `QUICK_VARIANTS_MAX` (`src/schemas/inventory-v2.schema.ts`).

#### API

- **Tope de 100 por operación** (antes 50) en `POST /inventory/products/quick`, `POST /inventory/products/:id/variants/bulk` y `POST /inventory/skus/suggest`. Con 101, `VARIANT_LIMIT` con `max: 100` («Puedes crear hasta 100 variantes a la vez.»), sin crear nada. Nada más cambia: mismas reglas, misma transacción idempotente con el orden de bloqueo de [Agents.md](../Agents.md), mismo límite de cuerpo (256 kB; 100 filas ocupan unos 25 kB).
- **Tiempo medido** (`test:quick-create-postgres`, PostgreSQL 17 local, HTTP incluido): crear una referencia con 100 variantes, sus términos y 100 entradas «Alta inicial», entre **0,58 s y 0,95 s** en cuatro ejecuciones (922, 579, 947 y 835 ms); repetir la misma operación, 12–17 ms (lee el recibo); agregar 100 más a la misma referencia, 0,66–0,93 s. La transacción tiene 30 s de límite. En producción, cada consulta suma la latencia entre Render y la base; con unas 6 consultas por fila se espera del orden de 1 a 3 s.

#### Pantalla

- **Dos modos en «Variantes»:** «Lista de variantes» (por defecto, en «Nuevo producto» y en «Agregar variantes») y «Combinar atributos · avanzado» (el formulario de I-8b), que se elige expresamente. Cada modo conserva lo escrito al cambiar al otro.
- **Valores para todas:** precio, costo, mínimo, garantía y condición. En la lista no hay «Stock inicial» común: el stock es una columna. Se copian, no se heredan (I-8b): un cambio va a las filas que no tienen un valor propio en ese campo y, si alguna lo tiene, pregunta «A todas las filas» o «Solo a las que no toqué».
- **Nombre del atributo:** uno para todas las filas, «Modelo» por defecto y editable («Diseño», «Color»…). Al agregar a una referencia, el primero de sus variantes.
- **La tabla:** Nombre de la variante, Código (opcional) y Stock inicial (solo por cantidad; un celular o un servicio no llevan stock). Empieza con 3 filas vacías; «Agregar fila» hasta 100. Una fila vacía se ignora.
  - **Código vacío = SKU automático.** La celda queda vacía y muestra el código que se usará («FORSI-IP17 (automático)»), calculado por `POST /inventory/skus/suggest`. Un código escrito se respeta (los ceros iniciales también) y se comprueba contra la cuenta.
  - **Pegar:** varias líneas en la primera celda crean una fila por línea, desde esa fila; las filas vacías de debajo se reutilizan. Con tabulaciones (copia de Excel) se reparten en nombre, código y stock. (Desde I-10b, una columna puede ser «También sirve para»: 9.16.) Con dos columnas, una línea pregunta «La 2.ª columna es: Código / Stock», con Código marcado por defecto; «Stock» la pasa al stock inicial y el código vuelve a ser automático (decisión del dueño del 11/12/2026). En productos sin stock (celulares y servicios) no se pregunta. Las líneas vacías se ignoran; «4,0» de Excel cuenta como 4. Una sola línea sin tabulaciones se pega como texto normal. Si no caben (más de 100 filas con algo escrito), se pegan las que caben y se avisa: «Pegaste 105 filas y el máximo es 100 por operación: sobran 5. Guarda estas y agrega el resto después con «Agregar variantes».».
  - **Enter** pasa a la misma celda de la fila siguiente; en la última, agrega una fila. Nunca envía el formulario.
  - **«Más»** despliega precio, costo, mínimo y código de barras propios de la fila; el botón pasa a «Más · propios».
- **Sin nombres en la lista** («Nuevo producto»): el producto se crea con una sola variante sin atributos, con el código y el stock de la primera fila (lo que antes era «un producto sin variantes»). En «Agregar variantes» hace falta al menos una.
- **Validación al escribir, en la fila exacta:** nombre repetido en la lista, nombre que ya existe en la referencia, código repetido en la lista, código que ya existe en la cuenta, stock sin costo (I-8c: «Con stock inicial, escribe el costo (puede ser 0).»), precio, costo y mínimo no válidos, nombre de más de 80 caracteres o nombre completo de más de 160. Solo al intentar guardar: una fila con código o stock pero sin nombre, y una fila sin código mientras el automático no ha llegado.
- **Resumen** antes de guardar: variantes que se crean, unidades que entran y su valor a costo.
- **Atributo repetido (modo avanzado):** si dos atributos con valores tienen el mismo nombre (sin distinguir mayúsculas), no se generan filas ni se puede guardar, y aparece «Repetiste «Diseño». ¿Querías variantes separadas? Usa la lista.» con dos salidas:
  - «Usar la lista (n variantes)»: los valores de esos atributos pasan a filas de la lista, con ese nombre de atributo;
  - «Son atributos distintos: combinar»: el segundo pasa a llamarse «Diseño 2» (editable) y se combinan.
- **Errores:** ningún código en crudo. `VARIANT_LIMIT` muestra el `max` que responde la API (50 con una API anterior).

#### Interpretaciones (aceptadas por el dueño el 11/12/2026)

- El «Código» de la lista es el SKU (como `00228` del dueño); el código de barras va en «Más».
- Solo la primera celda (el nombre) convierte un pegado de varias líneas en filas, como pide la fase; en las demás celdas se pega como texto.
- «Confirmar» un atributo repetido es renombrarlo («Diseño 2»): la API rechaza dos atributos con el mismo nombre en una variante, así que no se pueden combinar con el mismo nombre.

#### Despliegue simultáneo

Sin migración: se puede publicar en cualquier orden.

- **API nueva con el panel anterior:** sin cambios visibles; el panel anterior no envía más de 50 filas.
- **Panel nuevo con la API anterior (mientras Render termina):** hasta 50 variantes todo funciona igual. Con 51 a 100, la sugerencia de códigos responde 400 y la celda queda en «Automático» sin código; al guardar, esas filas piden «Escribe un código o espera el automático.», y si se escriben a mano la API anterior responde `VARIANT_LIMIT` con `max: 50`, que el panel muestra como «Puedes crear hasta 50 variantes a la vez.». No se crea nada. Es transitorio.

Pruebas:
- API: `src/routes/inventory-v2.routes.test.ts` (100 aceptadas, 101 con su mensaje y `max: 100` en las dos rutas) y `test:quick-create-postgres` (etapa I-9: 100 variantes con códigos, stock y entradas en una operación, con el tiempo; la repetición devuelve lo mismo sin escribir; 100 más a la misma referencia; un nombre que ya tiene; 101 rechazadas en las dos rutas sin crear nada).
- Frontend: `scripts/verify-inventory-quick-ui.mjs` (pegar con y sin tabulaciones, dos columnas como código o como stock, líneas vacías, más de 100, valores propios, nombres y códigos repetidos, nombres de la referencia, costo con stock, lista sin nombres, aviso de atributo repetido, `VARIANT_LIMIT` con el `max` de la API) y `test:inventory-browser` a 1440 y 375 px (pegar 20 modelos con código y stock, dos columnas con la pregunta Código / Stock a 375 px, errores por fila, «Más», Enter, el modo avanzado con el aviso de atributo repetido y sus dos salidas, y 5 variantes más a la referencia de 67). `test:units-browser` y `test:inventory-e2e` siguen pasando con el formulario nuevo.

### 9.15 I-10 implementada (compatibilidades simples: «También sirve para»)

Implementada el 11/12/2026 en la rama `i-10`, sobre `main` (`8519bdf`, con I-9 publicada). **Sin migración.** Caso del dueño: un forro de «Samsung A36» también sirve para el «A37». Decirlo debe tomar segundos, y buscar «A37» debe encontrarlo en Inventario, en Vender y en la tienda.

Código:
- API: `src/repositories/item-compatibilities.repository.ts` (escrituras, sugerencias, historial y la lectura `compatibleModelsFor`, una sola consulta), `src/services/item-compatibilities.ts` (reglas puras) y las rutas en `src/routes/inventory-v2.routes.ts`.
- Panel: `components/inventory-v2/compatibility.tsx` y `lib/item-compatibilities-ui.mjs`.

#### Diagnóstico (antes de I-10)

- Las compatibilidades ya vivían en la **variante**: un `CompatibilitySet` por artículo de inventario y una fila `ItemCompatibility` por (conjunto, modelo), con estados `PENDING`, `VERIFIED`, `REJECTED` y `WITHDRAWN`, evidencia y motivo. La ficha mostraba la unión de toda la referencia («Compatible con») y, debajo, la pantalla técnica de I-1 (diccionario de marcas y modelos, estados, evidencias, «Añadir como pendiente» y auditoría en crudo).
- El `searchKey` de cada variante ya incluía los nombres y alias de sus modelos `PENDING` o `VERIFIED` (conjunto, modelo y nombre no retirados; la marca del modelo no entra), y triggers de la base lo recalculan al insertar o cambiar una compatibilidad, un nombre o un modelo.
- La base exige: `VERIFIED` con `verifiedAt`, `verifiedById` = dueño, tipo de evidencia y una referencia o nota; `REJECTED` y `WITHDRAWN` con un motivo de 3 caracteres o más; las demás sin verificación. El historial (`compatibility_events`) y los recibos son inmutables. Nada de esto pide una migración para I-10.

#### API

| Ruta | Cuerpo | Respuesta | Errores |
| --- | --- | --- | --- |
| `GET /inventory/device-models/suggest?q=` (nueva, lectura) | — | `models[]` (`modelId`, `name`, `brand`, `alias`; hasta 10) y `proposal` (`brand`, `model`, `brandExists`) | 400 `INVALID_INVENTORY_QUERY` |
| `POST /inventory/compatibilities` (nueva) | `operationId`, `requestId?`, `itemIds` (1 a 100, sin repetir) y `model`: `{ modelId }` o `{ brandName, modelName }` | `model` (`modelId`, `name`, `brand`), `created` (`brand`, `model`), `added`, `alreadyThere` y `variants[]` (`id`, `compatibleModels`) | 400 `COMPATIBILITY_LIMIT` (`max: 100`); 404 `VARIANT_NOT_FOUND` (también de otra cuenta), `MODEL_NOT_FOUND`; 409 `DEVICE_RETIRED`, `IDEMPOTENCY_CONFLICT` |
| `POST /inventory/variants/:id/compatibilities/remove` (nueva) | `operationId`, `requestId?`, `modelId` | `removed` y `variant` (`id`, `compatibleModels`) | 404 `VARIANT_NOT_FOUND`, `COMPATIBILITY_NOT_FOUND`; 409 `IDEMPOTENCY_CONFLICT` |
| `GET /inventory/variants/:id/compatibilities/history?page=` (nueva, lectura) | — | `items[]` (`id`, `occurredAt`, `action`: `ADDED` o `REMOVED`, `model`), 25 por página | 404 `VARIANT_NOT_FOUND` |

- **Agregar** es una sola transacción idempotente (recibo `COMPATIBILITY_SIMPLE_ADD`), con los bloqueos `group` de Inventario v2 (`lockInventoryOwner`, identidad y `compatibility-v1`, los mismos de la API de I-1): no hay bloqueo nuevo y no mueve dinero ni existencias.
  - **El modelo:** por `modelId` (de la cuenta, no retirado) o por nombre. La marca se reutiliza si su nombre o un alias coincide (`normalizedKey`: minúsculas y espacios colapsados); el modelo, si un nombre o alias de esa marca coincide. Si no existen, se crean con su nombre canónico y sus eventos (`BRAND`/`BRAND_NAME`/`MODEL`/`MODEL_NAME`), como en I-1.
  - **Cada variante:** crea su conjunto si falta (evento `SET`). Una compatibilidad nueva nace `VERIFIED`, con `verifiedAt`, `verifiedById` = dueño, evidencia `SELLER_TEST` y la nota «Agregada por el dueño en «También sirve para».». Una que ya estaba `VERIFIED` cuenta en `alreadyThere` y no escribe nada.
  - **Una que estaba `PENDING`, `WITHDRAWN` o `REJECTED` pasa directo a `VERIFIED`**, en la misma fila, con un evento `STATUS_CHANGED`. La API de I-1 exige pasar antes por `PENDING`; esta ruta no, porque agregar es la decisión del dueño de que sirve (la base lo permite).
  - Con 101 variantes, `COMPATIBILITY_LIMIT` sin escribir nada.
- **Quitar** (recibo `COMPATIBILITY_SIMPLE_REMOVE`) deja la fila en `WITHDRAWN` con el motivo «Quitada por el dueño en «También sirve para».», sin verificación, y un evento `STATUS_CHANGED`. Nunca se borra. Si ya estaba fuera, responde `removed: false` sin escribir.
- **El `searchKey`** lo recalcula la base al agregar y al quitar (trigger `item_compatibilities_search_keys`); el ensayo lo comprueba en las dos direcciones.
- **Las vistas** de Inventario (`GET /inventory/products`, `GET /inventory/products/:id`, la variante de las escrituras) traen en cada variante `compatibleModels` (`modelId`, `name`, `brand` y `pending`; sin evidencias), en el orden en que se agregaron. Con `q`, `GET /inventory/products` y `GET /inventory/search` (Vender) añaden `matchedModels`: los nombres de los modelos que la búsqueda nombra («sirve para A37»). `GET /inventory/products/:id` conserva `compatibleModels` a nivel de referencia para el panel anterior.
- **Activa** significa lo mismo que en el `searchKey`: `PENDING` o `VERIFIED`, con conjunto y modelo no retirados. Decisión del dueño (11/12/2026): una `PENDING` de la pantalla anterior llega con `pending: true`; el panel la muestra «sin confirmar» con «Confirmar» y **la tienda no la muestra ni busca por ella**. «Confirmar» es la misma `POST /inventory/compatibilities` con `{ modelId }`: la deja `VERIFIED`.
- **Marca y modelo («Samsung A37»)**, decisión del dueño del 11/12/2026. El `searchKey` no tiene la marca de los modelos, y cambiarlo pediría una migración. Por eso, con dos palabras o más, `searchCondition` (Inventario y Vender) también acepta una variante si cada palabra está en la marca (nombre o alias) o en un nombre de uno de sus modelos activos. Lo hace con un `EXISTS` que lee el conjunto por `(ownerId, inventoryItemId)`. «Samsung A37», «A37 Samsung» y «Samsung Galaxy A37» encuentran el forro; «Motorola A37» no. Buscar solo la marca no lo encuentra por sus modelos (no hacía falta).

#### Tienda (sin SKU)

- **Tarjeta:** `modelNames`, con los nombres y alias de los modelos **verificados** de sus variantes visibles, y también con la marca delante («Samsung A37», salvo si el nombre ya empieza por ella). La búsqueda del navegador (`matchesStoreSearch`, palabra por palabra) los suma al nombre, la marca, la descripción, la categoría y las etiquetas de variante: «Samsung A37» encuentra el forro sin cambiar el navegador. Nunca SKU, código de barras, `searchKey`, ids ni estados. Los alias pueden verse (decisión del dueño, 11/12/2026); el panel lo indica con «Se ve en la tienda».
- **Detalle:** cada variante trae `compatibleModels` (nombres canónicos de los verificados) y la página muestra «También sirve para: Galaxy A37» para la variante elegida. Desde C-9b trae también `modelLabels` (los mismos modelos con sus alias y su marca), con los que busca el selector de la ficha ([contrato del catálogo, 5.1](catalog-contract.md#51-selector-de-variantes-en-la-ficha-pública-c-9)).
- La lista lee los modelos de toda la cuenta en una sola consulta más (12 en total con 10 000 variantes, `test:store-inventory-postgres`).

#### Pantalla

- **Ficha → Ficha, en cada variante: «También sirve para».**
  - **Chips** con el modelo («Samsung Galaxy A37»: la marca delante si el nombre no la tiene) y una × para quitarlo. Una `PENDING` heredada sale con borde discontinuo, «sin confirmar» y el botón «Confirmar».
  - **Debajo, «Se ve en la tienda»:** «Se ve en la tienda: la encuentran por estos modelos y sus otros nombres.», «Se ve en la tienda, salvo los modelos sin confirmar.» o, si todas están sin confirmar, «Los modelos sin confirmar no se ven en la tienda: confírmalos para que se vean.».
  - **Un solo campo, «Agregar modelo»,** con autocompletado de los modelos y marcas de la cuenta, por nombre o alias, sin tildes ni espacios. Los que la variante ya tiene no se ofrecen.
  - **Si no existe,** la última opción es «Crear «Samsung A37»». Abre una línea con la marca (la primera palabra, editable) y el modelo; la marca se reutiliza si ya existe.
  - **«Historial»**, discreto, abre la lista de lo agregado y quitado, con su fecha. Sin estados ni evidencias.
- **Varias a la vez: «Agregar compatibilidad».** Aparece en la barra de selección de las variantes de la ficha y en la de productos de la lista (todas sus variantes). Elige un modelo (o lo crea) y lo agrega en una operación. Con más de 100 lo dice antes de enviar.
- **«Sirve para A37»:** en la lista de Inventario al buscar, y en las tarjetas de Vender.
- **Retirado del panel:** la sección «Compatible con», el bloque «Compatibilidades de …» (`components/inventory/InventoryCompatibilities.tsx`), sus parsers (`lib/compatibilities.mjs`) y sus pruebas (`scripts/verify-compatibilities.mjs` y `scripts/verify-compatibilities-browser.mjs`, con el script `test:compatibilities-browser`). Con ellos se van los estados, las evidencias y los botones «pendiente».
- **Errores:** ningún código en crudo; `COMPATIBILITY_LIMIT`, `MODEL_NOT_FOUND`, `DEVICE_RETIRED` y `COMPATIBILITY_NOT_FOUND` tienen su texto.

#### API anterior (se mantiene)

Las rutas de I-1 (`/device-brands`, `/device-models`, `/inventory/items/:id/compatibilities` y `/inventory/items/:id/compatibility-events`) **siguen publicadas**:
- el panel publicado las usa durante el despliegue simultáneo;
- el diálogo «Agrupar» del panel nuevo usa `GET /device-models/:id` para nombrar los conflictos de compatibilidad.

Retirarlas es una fase posterior, cuando el panel nuevo esté publicado y «Agrupar» lea el nombre de otra fuente.

#### Despliegue simultáneo

Sin migración: se puede publicar en cualquier orden.

- **API nueva con el panel anterior:** sin cambios visibles. Las respuestas traen campos de más que el panel anterior ignora, y su pantalla de compatibilidades sigue funcionando con la API de I-1.
- **Panel nuevo con la API anterior:** las variantes llegan sin `compatibleModels`, así que «También sirve para» se ve vacía. Agregar, sugerir o quitar responde 404, y el panel lo muestra en español sin escribir nada. La tienda no trae `modelNames` y busca como antes. Es transitorio.

Pruebas:
- API:
  - `src/services/item-compatibilities.test.ts` (marca y modelo de un texto, coincidencias sin tildes ni espacios y «sirve para»);
  - `src/routes/inventory-v2.routes.test.ts` (100 aceptadas, 101 con `COMPATIBILITY_LIMIT`, cuerpos estrictos, dueño de la sesión y errores en español);
  - `src/services/public-store.test.ts` (la tienda solo recibe nombres: ni id, ni marca, ni estado);
  - `test:simple-compatibilities-postgres`, 10 etapas: marca y modelo nuevos; idempotencia; modelo existente por nombre o id; sugerencias; «A37» y «Samsung A37» en Inventario y en Vender («Motorola A37» no); quitar y volver a agregar con el `searchKey` en las dos direcciones y el historial; una `PENDING` heredada («sin confirmar» y «Confirmar»); 100 variantes (0,75 a 1,13 s en PostgreSQL local; la repetición, 7 a 13 ms) y 101 rechazadas; otra cuenta con 404; la tienda por nombres, con la marca delante, solo verificados (una `PENDING` aparece al confirmarla) y nunca por SKU.
- Frontend:
  - `scripts/verify-item-compatibilities-ui.mjs`;
  - `scripts/verify-public-store.mjs` (búsqueda por `modelNames`, también «Samsung A37», nunca por SKU);
  - `scripts/verify-sell-catalog.mjs` («sirve para» en Vender);
  - `test:inventory-browser` a 1440 y 375 px: chips, autocompletado, crear modelo, quitar, historial, «Se ve en la tienda», «sin confirmar» y «Confirmar», la acción masiva desde la ficha y desde la lista, y «Sirve para» al buscar «A37» y «Samsung A37»;
  - `verify-ui-pilot.mjs --https-api --public-store` a 1440 y 375 px: búsqueda «a37» y «Galaxy A57», ninguna por SKU, y «También sirve para» en el detalle.

### 9.16 I-10b implementada (compatibilidades al crear el producto o las variantes)

Implementada el 14/12/2026 en la rama `i-10b`, sobre `main` (`0ac410f`). **Sin migración.** «También sirve para» se registra al crear el producto o al agregar variantes, sin entrar después a cada una.

Código:
- API: `addModelsToNewVariants` y `resolveModels` (`src/repositories/item-compatibilities.repository.ts`), reglas puras en `src/services/item-compatibilities.ts`, y las dos altas rápidas en `src/repositories/inventory-v2.repository.ts`.
- Panel: `components/inventory-v2/quick-models.tsx` (chips y campo), `quick-list.tsx` (la columna), `quick.tsx` (campo común y resumen), `lib/quick-models-ui.mjs` y `lib/inventory-quick-ui.mjs` (reglas puras).

#### API

`POST /inventory/products/quick` y `POST /inventory/products/:id/variants/bulk` aceptan dos campos opcionales:

```jsonc
{
  "operationId": "…",
  "product": { "name": "Forro Silicona" },          // solo en /products/quick
  "variants": [
    { "sku": "FS-A36", "attributes": [{ "name": "Modelo", "value": "A36" }], "price": "25000", "cost": "9000", "initialStock": 4,
      "compatibleModels": [{ "modelId": "…" }, { "brandName": "Samsung", "modelName": "A37" }] }   // los de la fila
  ],
  "compatibleModelsForAll": [{ "brandName": "Samsung", "modelName": "A57" }]                        // se suman a todas
}
```

Cuando se envía alguno, la respuesta añade `compatibilities`: `added` (filas creadas), `models` (modelos distintos), `createdModels` (`modelId`, `name`, `brand`) y `createdBrands` (nombres). Sin esos campos, el cuerpo, su hash y la respuesta son los de I-9.

- **Una sola operación.** Variantes, precios, entradas, marcas, modelos y compatibilidades van en la misma transacción idempotente y con el mismo recibo. Si algo falla, no queda nada: tampoco las marcas ni los modelos nuevos.
- **Verificadas por el dueño**, igual que en I-10: `VERIFIED`, `SELLER_TEST`, la misma nota y los mismos eventos (`SET`, `COMPATIBILITY`, `BRAND`, `BRAND_NAME`, `MODEL`, `MODEL_NAME`). El «Historial» de la ficha las muestra.
- **Sin duplicar.** Un modelo repetido en la fila y en el campo común cuenta una vez. Una marca o un modelo por nombre se reutiliza si ya existe un nombre o alias igual, **sin distinguir mayúsculas, tildes ni espacios repetidos** (`deviceNameFold`). Los signos sí cuentan: «S20» y «S20+» son modelos distintos. La clave de la base (`normalizedKey`) sí distingue tildes y no cambia; la comparación se hace en la API, bajo el bloqueo `compatibility-v1`. Vale también para «Agregar modelo» de la ficha y para las sugerencias de I-10.
- **Bloqueos:** con modelos, `money-group`: dinero de la cuenta → identidad → `compatibility-v1`, en el orden de [Agents.md](../Agents.md). Sin modelos, `money`, como antes. No hay bloqueos nuevos.
- **Topes:** 100 variantes por operación (sin cambios) y **10 modelos por variante**, contando los comunes (`MODEL_LIMIT`; decisión del dueño del 14/12/2026). «También sirve para» de la ficha no tiene tope: ahí se agrega un modelo por operación. El cuerpo admite 512 kB (antes 256). **Desde I-14: 30 modelos por variante, también en la ficha, y 1,5 MB** ([9.22](#922-i-14-hasta-30-modelos-por-variante-también-en-la-ficha)).
- **Errores:** 400 `MODEL_LIMIT` (`max: 10`, 30 desde I-14, sin crear nada); 404 `MODEL_NOT_FOUND` (también de otra cuenta) y 409 `DEVICE_RETIRED`, los dos con `modelIds` cuando se conocen, para marcar el chip.
- **`POST /inventory/device-models/resolve`** (nueva, lectura): `names` (1 a 200) → `rows[]` con `name`, `model` (el de la cuenta, o `null`) y `proposal` (`brand`, `model`, `brandExists`). Reconoce «marca + nombre o alias», o solo el nombre si un único modelo lo tiene. El panel la usa para lo pegado y para los modelos nuevos.
- **`searchKey`:** lo recalcula la base. Los conjuntos se insertan retirados y se activan al final de la misma transacción: así el trigger reescribe cada variante una vez, no una por modelo (con 3000 compatibilidades, antes de bajar el tope, pasó de unos 20 s a unos 9,5 s). Nadie ve el estado intermedio.
- **Eventos** de las escrituras de Inventario v2: se insertan en lotes de 500, no uno por uno.

**Tiempo medido** (PostgreSQL 17 local, HTTP incluido): 100 variantes con 5 modelos cada una (500 compatibilidades), **2,2–2,3 s**. El máximo admitido, 100 variantes con 10 modelos (1000 compatibilidades, 303 modelos nuevos), **4,6 s**. La transacción tiene 30 s de límite.

#### Pantalla

- **Cuarta columna, «También sirve para (opcional)»,** en la lista de «Nuevo producto» y de «Agregar variantes»: el mismo campo con sugerencias de la ficha y, debajo, los chips. En celular va bajo el código y el stock. Enter con el campo vacío pasa a la fila siguiente; Enter con sugerencias elige; Escape cierra solo las sugerencias. Nada de eso envía ni cierra el formulario.
- **Modelo nuevo:** «Crear «Samsung A37»» propone la marca de la primera palabra. El chip dice «nuevo» y al tocarlo se cambian la marca y el modelo; el cambio va a todas las filas que lo tienen.
- **«Todas sirven también para (opcional)»,** en «Valores para todas». Se suma a lo de cada fila y sirve también en «Combinar atributos», que no tiene la columna.
- **Pegar:** en los dos campos, una lista separada por comas crea un chip por modelo. En la primera celda de la lista, una columna puede traer los modelos separados por coma o punto y coma. «La 2.ª columna es», «La 3.ª columna es» y «La 4.ª columna es» ofrecen Código, Stock y También sirve para. Por defecto:
  - dos columnas: Código, como en I-9, o También sirve para si alguna celda trae una lista;
  - tres: Código y Stock sin preguntar, como en I-9; si la tercera trae letras, es También sirve para y se pregunta;
  - cuatro: Código, Stock y También sirve para.
  - Elegir para una columna lo que ya es otra las intercambia.
- **Una palabra sola que la cuenta no tiene («X6»)** queda como «falta la marca» y la fila se marca hasta que se escriba.
- **Tope de 10 por variante (30 desde I-14, con «Máximo 30 modelos por variante» ([9.22](#922-i-14-hasta-30-modelos-por-variante-también-en-la-ficha))):** al pasarse, la fila dice «Son 12 modelos, contando los que van para todas, y el máximo es 10 por variante: quita 2.», y el campo común lo dice debajo si se pasa solo. No se envía nada.
- **Resumen antes de guardar:** «También sirve para: 14 compatibilidades con 5 modelos. 3 modelos nuevos: …». Si no se pudo consultar la lista de modelos, lo dice y recuerda que al guardar no se duplica ninguno.

#### Despliegue simultáneo

Sin migración: se puede publicar en cualquier orden.

- **API nueva con el panel anterior:** sin cambios.
- **Panel nuevo con la API anterior:** sin modelos, todo funciona. Con modelos, la API anterior no conoce los campos y responde 400 («Revisa los datos»), sin crear nada. Es transitorio: al terminar Render, guardar de nuevo funciona.

Pruebas:
- API: `src/services/item-compatibilities.test.ts`, `src/routes/inventory-v2.routes.test.ts` y `test:simple-compatibilities-postgres` (6 etapas nuevas: por fila y comunes, sin duplicar marcas ni modelos; «A37» y «Samsung A37» encuentran las variantes nuevas; idempotencia; un modelo no válido deshace todo; reutilización y nombres pegados; 100 variantes con su tiempo y 101 rechazadas).
- Frontend: `scripts/verify-item-compatibilities-ui.mjs`, `scripts/verify-inventory-quick-ui.mjs` y `test:inventory-browser` a 1440 y 375 px (modelos en una fila, campo común, pegado con la columna de modelos, marca que falta, resumen, una sola operación, búsqueda y «Agregar variantes»).

### 9.17 I-10c implementada (compatibilidades por modelo, en todos los productos)

Implementada el 14/12/2026 en la rama `i-10c`, sobre `main` (`ff07974`), y publicada en `main` el mismo día (`c2ad86a`). **Sin migración.** Caso del dueño: agregar «A37» de una vez a todas las variantes de «Samsung A36», en todos los forros, desmarcando las que no sirvan.

**Decisión del dueño (14/12/2026), opción a:** se aplica una vez, a lo que existe en ese momento. No es una regla: una variante creada después no lo hereda.

Código:
- API: `src/services/model-match.ts` (la regla, pura), `compatibilityCandidates` y `addCompatibility` (`src/repositories/item-compatibilities.repository.ts`).
- Panel: `app/dashboard/inventario/compatibilidades`, `components/inventory-v2/ModelCompatibilityPage.tsx` y `lib/model-compatibility-ui.mjs` (reglas puras).

#### Qué variantes son de un modelo

Una variante entra si cumple cualquiera de estas condiciones, y la fila dice cuál:
- **«ya compatible»:** tiene ese modelo `VERIFIED` en «También sirve para». Una `PENDING` no cuenta.
- **«nombre»:** su nombre contiene el modelo **como palabras completas**:
  1. Se comparan el nombre del producto y los valores de los atributos, en palabras, sin tildes ni mayúsculas. Espacios, guiones y barras separan palabras, y las palabras seguidas se unen: «A 36», «A-36» y «a36» son iguales. «A36s», «A365» y «A136» son otra palabra y no entran.
  2. Valen el nombre y los alias del modelo, con o sin la marca: «A36», «Samsung A36», «Galaxy A36», «SamsungA36». «Galaxy», «Moto», «iPhone» y «Pixel» equivalen a su marca.
  3. **No entra si la palabra siguiente la hace otro teléfono:** Pro, Max, Plus, +, Ultra, Lite, Mini, FE, SE, Neo, Prime, Power, Edge, 4G, una letra de versión (S, C, T, I, R), un año (2024)…
  4. **No entra si otra marca va justo antes** («Redmi A36») o si el producto nombra otra marca y no la del modelo («Forros Xiaomi» · «A36»). Tampoco «Tab A36» (otra línea).
  5. Un modelo que sin marca es solo un número o empieza por número («13», «13 Pro») necesita la marca al lado o en el nombre del producto: «iPhone 13» o «Forros iPhone» · «13».
  6. Si la variante tiene un atributo «Modelo», decide ese atributo: en «Forros A36 y A37», la variante «A37» no es del A36.

- **«nombre (5G)»** (decisión del dueño del 14/12/2026): el nombre dice el modelo seguido de «5G» («A36 5G», «A36 (5G)», «Forro A36 5G» · «Negro»), porque muchos lo escriben así. Sale en la lista **desmarcada**.
  - Si la cuenta tiene en uso un modelo propio con 5G («A36 5G» o «Galaxy A36 5G», de la misma marca, también como alias), la variante es de ese otro modelo y no entra.
  - Si ya es compatible con el modelo, sale marcada, con los dos motivos. Si «A36 5G» es un alias del propio «A36», el motivo es «nombre».
  - «A36 4G», «A36s 5G» y «A36 5G Pro» siguen fuera.

Solo entran productos activos por cantidad (confirmado por el dueño). Los celulares con IMEI y los servicios no: no son algo que «sirva» para otro modelo.

#### API

| Ruta | Entrada | Respuesta | Errores |
| --- | --- | --- | --- |
| `GET /inventory/compatibilities/candidates` (nueva, lectura) | `modelId`, o `brandName` y `modelName`; `page?` | `model` (`modelId` o `null`, `name`, `brand`), `variants[]` (`id`, `name`, `sku`, `stock`, `attributes`, `reasons`: `NAME` o `NAME_5G`, y/o `COMPATIBLE`, `product`, `category`, `compatibleModels`), `total`, `page`, `pageSize` (200) y `hasMore` | 400 `INVALID_INVENTORY_QUERY`; 404 `MODEL_NOT_FOUND` (también de otra cuenta) |
| `POST /inventory/compatibilities` (la de I-10) | nuevo campo opcional `skipOverLimit: true` | añade `overLimit[]` (ids que no se tocaron) | los de I-10 |

- La lectura no escribe nada: un modelo que la cuenta no tiene se busca por su nombre, sin crearlo. La base preselecciona con `searchKey` y la regla decide en la API.
- **`skipOverLimit`:** una variante que pasaría de 10 modelos (30 desde I-14 ([9.22](#922-i-14-hasta-30-modelos-por-variante-también-en-la-ficha))) queda como estaba y vuelve en `overLimit`. Se comprueba bajo el bloqueo `compatibility-v1`, no solo en el panel. Sin el campo, el cuerpo, su hash y la respuesta son los de I-10 (la ficha sigue sin tope; desde I-14 la ficha rechaza el modelo 31 con `VARIANT_MODELS_FULL`).
- Una variante ajena o borrada: 404 `VARIANT_NOT_FOUND` y no cambia nada de ese lote.

#### Pantalla

Botón «Compatibilidades por modelo» en Inventario, junto a «Categorías».
1. **¿Qué modelo tienes?** El mismo autocompletado; si no existe, «Buscar «Samsung A36»».
2. **Revisa las variantes:** por producto, todas marcadas menos las de «nombre (5G)». Se desmarca una, un producto entero o todo. Los filtros por producto y categoría solo cambian lo que se ve; los botones actúan sobre lo filtrado y el contador dice cuántas marcadas quedan fuera del filtro.
3. **¿Para qué otros modelos sirven?** Uno o varios, con chips, y se pueden crear. La fila dice «Ya lo tiene» o «Queda fuera: tendría 11 modelos y el máximo es 10». Con varios modelos, la variante que no los admite todos queda fuera entera.
4. **Confirma:** «Se agregará Samsung A37 a 34 variantes de 6 productos. 3 ya lo tienen.». Después, lo que se hizo, por modelo y por producto, y las que quedaron fuera.

- **Lotes:** uno por modelo y 100 variantes. La clave de cada lote sale de una sola para toda la acción (`batchKey`), así que un lote repetido no se aplica dos veces.
- **Si se corta,** la pantalla dice «Quedó a medias: 100 de 250 listas» y «Continuar» sigue desde ahí, también al recargar: el plan queda en `sessionStorage` de esa pestaña y esa cuenta (ids y nombres de productos, sin datos personales) y se borra al terminar. Si se pierde, empezar de nuevo tampoco duplica.
- **Deshacer:** con «Quitar un modelo» desde I-10d ([9.18](#918-i-10d-implementada-quitar-un-modelo-de-muchas-variantes)).

**Tiempo medido** (PostgreSQL 17 local, HTTP incluido): leer 257 candidatas, 45 ms; agregar un modelo a 250 variantes en 3 lotes, 2,1 s (el más lento, 0,8 s).

#### Despliegue simultáneo

Sin migración: se puede publicar en cualquier orden. La API nueva no cambia nada para el panel anterior. El panel nuevo con la API anterior recibe 404 al buscar variantes y lo dice; no llega a escribir.

Pruebas:
- API: `src/services/model-match.test.ts` (la regla), `src/routes/inventory-v2.routes.test.ts` y `test:simple-compatibilities-postgres` (4 etapas nuevas: candidatas; 250 variantes en 3 lotes con corte y reanudación; «A37» encuentra las elegidas y ninguna desmarcada; tope de 10 y variante ajena).
- Frontend: `scripts/verify-model-compatibility-ui.mjs` y `test:model-compatibility-browser` a 1440 y 375 px.

### 9.18 I-10d implementada (quitar un modelo de muchas variantes)

Implementada el 14/12/2026 en la rama `i-10d`, sobre `main` (`c2ad86a`). **Sin migración.** Decisión del dueño: el mismo flujo de [9.17](#917-i-10c-implementada-compatibilidades-por-modelo-en-todos-los-productos), al revés.

#### API

| Ruta | Entrada | Respuesta | Errores |
| --- | --- | --- | --- |
| `GET /inventory/compatibilities/candidates` (la de I-10c) | nuevo `having=true` opcional | la misma, solo con las variantes que tienen el modelo. `product.archived` dice si el producto está archivado | los de I-10c |
| `POST /inventory/compatibilities/remove` (nueva) | `operationId`, `requestId?`, `itemIds` (1 a 100, sin repetir) y `modelId` | `model`, `removed` y `notThere[]` (ids que ya no lo tenían) | 400 `COMPATIBILITY_LIMIT` (más de 100); 404 `VARIANT_NOT_FOUND` o `MODEL_NOT_FOUND` (también de otra cuenta); 409 `IDEMPOTENCY_CONFLICT` |

- **Qué variantes salen con `having`:** las que lo tienen en «También sirve para», confirmado o «sin confirmar», de cualquier tipo de producto y también archivado. No cuenta el nombre: una variante llamada «A37» que no lo tiene en la lista no sale, porque no hay nada que quitar.
- Quitar hace lo mismo que la ficha (I-10): la fila pasa a `WITHDRAWN`, con su evento en el historial, y sale de la búsqueda y de la tienda. Nada se borra; si se agrega otra vez, vuelve la misma fila.
- Una operación por lote, todo o nada: una variante ajena o borrada rechaza el lote entero. Una que ya no lo tiene no es un error.
- No cambia nombres, precios, existencias ni los demás modelos.

#### Pantalla

«Compatibilidades por modelo» empieza con «Agregar un modelo» o «Quitar un modelo». Para quitar: elegir el modelo, revisar las variantes que lo tienen (empiezan **desmarcadas**, para que nada se quite sin elegirlo: se marca una, «Marcar producto» o «Marcar todo»; el botón rojo dice de cuántas se quita) y confirmar: «Se quitará Samsung A37 de 34 variantes de 6 productos.».

Los lotes, las claves, «Continuar» y la reanudación al recargar son los de I-10c. El plan guardado lleva `version: 2`: el panel de I-10c, que solo sabe agregar, no lo toma por suyo.

**Corrección incluida (I-10b):** al pegar modelos, pulsar ✕ justo cuando terminaba la comprobación no quitaba el modelo (cambiaba su clave interna). Ahora sí (`dropModel`).

**Tiempo medido** (PostgreSQL 17 local, HTTP incluido): quitar un modelo de 250 variantes en 3 lotes, 2,1 s (el más lento, 0,9 s).

#### Despliegue simultáneo

Sin migración, en cualquier orden. La API nueva no cambia nada para el panel anterior. El panel nuevo con la API anterior recibe 400 al pedir `having` y lo dice; no llega a escribir.

Pruebas: `src/routes/inventory-v2.routes.test.ts`, `test:simple-compatibilities-postgres` (2 etapas nuevas), `scripts/verify-model-compatibility-ui.mjs` y `test:model-compatibility-browser` a 1440 y 375 px.

### 9.19 I-11 implementada (Importar / Exportar Excel; se retira la hoja)

Implementada el 15/12/2026 en la rama `i-11`, sobre `main` (`01024c7`). **Sin migración:** usa las tablas de los lotes (`inventory_batches`, `inventory_batch_rows`).

Pantalla `/dashboard/inventario/importar`, desde «Importar / Exportar» en Inventario, en cuatro pasos: **Descargar, Subir, Revisar y Confirmar**.

#### El archivo

Una hoja «Inventario» con una fila por variante, e «Instrucciones» con un ejemplo (un forro para 5 modelos y un celular). Las filas con el mismo «Producto» son un solo producto. Columnas:

| Columna | Al crear | En una variante que ya existe |
| --- | --- | --- |
| Producto | Obligatoria | La identifica, con Variante o SKU |
| Sección (F4-3) | Inventario (si está vacía) o Repuestos | Solo con su casilla; si es distinta, es un error ([9.20](#920-f4-3-sección-inventario-o-repuestos)) |
| Tipo | Por cantidad (si está vacía), Por unidad (IMEI) o Servicio | No se cambia: si es distinto, es un error |
| Categoría, Marca, Descripción | Se guardan; la categoría que no existe se crea | Solo con la casilla; si no, avisa. Valen para todo el producto |
| Atributo, Variante | «Modelo» si está vacío; con dos, «Color / Capacidad» y «Negro / 128 GB» | La identifican |
| Código (SKU) | Se crea solo si está vacío | La identifica |
| Código de barras, Garantía (días), Condición | Se guardan | Solo con la casilla; si no, avisa |
| Precio, Costo | Versión 1 de los términos | Versión nueva de los términos. Desde F2c-2b, un costo con entrada se promedia; sin entrada, reemplaza ([9.23](#923-f2c-2b-las-entradas-con-costo-promedian)) |
| Stock mínimo | Se guarda | Se actualiza |
| Stock inicial / Entrada | Entrada con su movimiento | Entrada: se suma, nunca reemplaza |
| También sirve para | Hasta 10 modelos, verificados (30 desde I-14) | Se agregan; no se quita ninguno |

«Exportar mi inventario» usa el mismo formato y añade «Stock actual», solo informativa: al subir el archivo no se lee. Exporta los productos activos de la cuenta; si pasan de 2.000 variantes son varios archivos. Nunca lleva datos de clientes ni de otra cuenta.

#### Reglas

- **Una celda vacía no cambia nada** en lo que ya existe. Una fila igual a lo que hay no hace nada («Sin cambios»).
- **«Actualizar también los datos de la ficha»** (decisión del dueño del 15/12/2026): desmarcada en cada archivo. Marcada, cambia categoría, marca, descripción, código de barras, garantía y condición de lo que ya existe, y la vista previa muestra cada «antes → después». Está al subir y también en Revisar, donde vuelve a calcular el mismo archivo. Una celda vacía no borra el dato. Los del producto valen para todas sus variantes: basta una fila, y dos valores nuevos distintos son un error (`DETAIL_CONFLICT`). El tipo, el nombre y el SKU no se cambian. Si la ficha cambió después de la vista previa, la parte se rechaza (`IMPORT_STALE`).
- Con existencias, el costo es obligatorio (el de la fila o el que ya tiene la variante). Los movimientos llevan el motivo «Importación del dd/mm».
- Un celular («Por unidad») no recibe existencias por Excel: la fila queda marcada y sus equipos se registran con IMEI.
- **Errores** con fila y columna («Fila 14, columna Costo: falta el costo porque hay stock»). Con un solo error no se puede confirmar nada del archivo. Los **avisos** no bloquean («el precio baja a $ 20.000 y pausa la oferta de $ 22.000»).
- **Mercancía repetida:** si el mismo archivo ya se importó, o una fila repite una entrada hecha por Excel en las últimas 24 horas, hay que marcar «Sí, es mercancía nueva».
- Topes: 2.000 filas con datos, 5 MB de archivo y 4 MB de petición. El archivo se lee en el navegador, con las defensas ZIP y XML de `lib/product-import`; la API vuelve a validar cada celda.

#### API

| Ruta | Para qué | Errores |
| --- | --- | --- |
| `GET /inventory/imports` | Importación sin terminar, si hay hoja anterior y cuántos archivos tiene la exportación | — |
| `GET /inventory/imports/template`, `/export?file=n`, `/previous-sheet`, `/:id/pending` | Archivos .xlsx: plantilla, inventario, hoja anterior y filas que faltan | 404 `IMPORT_FILE_NOT_FOUND`, `PREVIOUS_SHEET_NOT_FOUND`, `IMPORT_NOT_FOUND` |
| `POST /inventory/imports/preview` | Vista previa de `importId`, `rows` y `updateDetails` (por defecto `false`). No cambia el inventario | 400 `INVALID_IMPORT`; 413 `IMPORT_TOO_LARGE`; 409 `IMPORT_IN_PROGRESS`, `IMPORT_DONE` |
| `POST /inventory/imports/:id/parts/:part/apply` | Aplica una parte: `planHash` y `acceptRepeat` | 404 `IMPORT_NOT_FOUND`; 409 `IMPORT_STALE`, `IMPORT_PART_ORDER`, `IMPORT_REPEATED`, `IMPORT_DISCARDED` |
| `POST /inventory/imports/:id/review` | Vuelve a calcular lo que falta cuando el inventario cambió | 404 `IMPORT_NOT_FOUND` |
| `POST /inventory/imports/:id/discard` | Olvida lo que falta; lo aplicado queda | — |

- **Partes de 200 filas**, en orden. Cada una es una transacción: cuenta (dinero) → recibo del lote → productos → artículos, según el orden de bloqueo del proyecto. Una parte ya aplicada devuelve su recibo y no repite nada, así que si se corta o se recarga la página se continúa desde ahí.
- Si un dato que la parte usa cambió después de la vista previa, la parte entera se rechaza (`IMPORT_STALE`) y se revisa otra vez. Las existencias no cuentan como cambio, porque la entrada se suma.
- El recibo guarda solo cantidades. Las partes se distinguen de los lotes anteriores (INV1) por `inputHash = "IMP2:<importación>:<archivo>"`; las rutas de lotes no las ven.

#### Qué se retiró

- Pantallas `/dashboard/inventario/hoja` (404) y `/dashboard/inventario/lotes` (redirige a `/importar`), con su cuadrícula y su lector.
- API `/inventory/workbook`: con sesión responde 404.
- Restos de la hoja libre: `free-workbook-restore.mjs` y `workbook-reading.ts`.

**Se conserva:** las tablas `inventory_workbooks` e `inventory_workbook_saves`, sin borrar nada. Si la cuenta tiene una hoja guardada, un enlace discreto la descarga como Excel (solo los valores; cambia lo dicho en 5.4). Las rutas `/inventory/batches` y `/inventory/export` siguen sin pantalla para que el panel anterior funcione durante el despliegue; se retiran en T-3 (decisión del dueño del 15/12/2026).

**Lo que la cuadrícula hacía y Excel no hace:** bajar o fijar existencias, pegar una tabla, CSV, borrar un costo y cambiar en masa el nombre o el SKU. Se hace en la ficha del producto.

**Tiempos medidos con 2.000 filas** (PostgreSQL 17 local, HTTP incluido): vista previa de filas nuevas, 1,8 s; confirmarlas (10 partes, 4.000 compatibilidades), 21 s, la parte más lenta 2,3 s; exportar, 0,4 s; vista previa de una actualización, 1,2 s; confirmarla, 2,1 s; vista previa con 2.000 cambios de ficha, 1,2 s; confirmarlos, 3,6 s. La lectura de «También sirve para» (`compatibleModelsFor`, compartida con Inventario y la tienda) va tabla por tabla: en una sola consulta, exportar justo después de importar tardaba 26 s porque PostgreSQL aún no tenía estadísticas. Leer el archivo en el lector, 0,7 s.

#### Despliegue simultáneo

Sin migración, en cualquier orden. API nueva con el panel anterior: los lotes y la exportación anteriores siguen. Panel nuevo con la API anterior: la pantalla dice «Esta función se está actualizando» y no escribe. Un lote anterior sin aplicar queda guardado, pero ya no tiene pantalla.

Pruebas: `src/services/inventory-import.test.ts`, `src/routes/inventory-import.routes.test.ts`, `test:inventory-import-postgres` (12 etapas), `scripts/verify-inventory-import.mjs`, `test:inventory-import-browser` a 1440 y 375 px y `test:inventory-e2e`.

### 9.20 F4-3: sección Inventario o Repuestos

Sin migración. Un repuesto es una referencia `QUANTITY` con `internalUse` y tiene su propia pantalla. Qué es, dónde no aparece y cómo se usa en una orden: [contrato de Servicio técnico, 19](service-contract.md#19-f4-3-repuestos-y-su-uso-en-las-órdenes).

En el Excel (9.19), los repuestos van en la misma hoja y los distingue la columna **«Sección»**. Se eligió una columna y no otra hoja para que el archivo exportado, la plantilla y la subida sigan teniendo un solo formato.

- **Vacía:** lo nuevo entra en Inventario y lo que existe se queda donde está. Por eso los archivos anteriores, sin la columna, funcionan igual.
- **Distinta a la actual:** es un error (`SECTION_MOVE`). Con la casilla «Permitir pasar productos entre Inventario y Repuestos» (`moveSections`, desmarcada en cada archivo), el producto completo cambia de sección y la vista previa lo avisa y lo cuenta aparte.
- **Filas del mismo producto con secciones distintas:** error `SECTION_MISMATCH`. Un valor que no sea una de las dos, `SECTION_INVALID`. Un producto por unidad (IMEI) o un servicio en Repuestos, `PART_KIND`.
- **El mismo nombre en las dos secciones:** la sección escrita dice cuál es.
- **Precio de un repuesto:** se ignora con un aviso, y se exporta vacío.

**Despliegue simultáneo.** Panel anterior con la API nueva: no lee la columna (avisa «no usamos estas columnas») y un repuesto nuevo entraría en Inventario. Panel nuevo con la API anterior: un archivo con «Sección» se rechaza sin escribir nada.

### 9.21 I-12: arreglos de Inventario (compatibilidad con el propio modelo y quitar variantes)

Rama `i-12`, sobre `main` (`9b2b064`), del 17 y 18/12/2026. La primera parte (la compatibilidad con el propio modelo) va **sin migración**. La segunda («Quitar variante») trae la migración `20261219100000_inventory_item_archive`, que el dueño aprobó el 18/12/2026 y **aplicó en producción** ese día con el [runbook](despliegue-i-12.md) (`migrate status` limpio). Publicada en `main` con push autorizado por el dueño el 18/12/2026.

#### Compatibilidad con el propio modelo

Antes se podía agregar a «Forro silicona · IP 14 Pro» el modelo «iPhone 14 Pro» (o su alias «IP 14 Pro») en «También sirve para». No sirve de nada: la variante ya es de ese modelo, y la búsqueda la encuentra por su nombre.

**La regla** es la de I-10c ([9.17](#917-i-10c-implementada-compatibilidades-por-modelo-en-todos-los-productos), `model-match.ts`): una variante es de un modelo cuando el nombre de la variante, del producto o el atributo «Modelo» lo dice, sin tildes, espacios, mayúsculas ni la marca, con cualquiera de sus nombres o alias. Solo cuenta el motivo `NAME`. `NAME_5G` («A36 5G» para el A36) no se rechaza, porque puede ser otro teléfono. La función `ownModelRule` construye una sola vez el comparador de cada modelo.

**Dónde se rechaza** (409 `COMPATIBILITY_OWN_MODEL`, «Esta variante ya es de ese modelo; no hace falta agregarlo.», con `count` y hasta 20 `variants` `{id, name, model}`):

| Camino | Qué pasa |
| --- | --- |
| Ficha, «Agregar modelo» (`POST /inventory/compatibilities`) | Se rechaza la operación entera, también si la variante es una de varias. No queda recibo. |
| Alta rápida y «Agregar variantes» (`compatibleModels` de la fila y `compatibleModelsForAll`) | Se deshace toda la creación, como con `MODEL_LIMIT`. El panel muestra «“Forro cuero · IP 14 Pro” ya es de Apple iPhone 14 Pro». |
| Excel (vista previa) | La fila tiene el error `OWN_MODEL` en la columna «Sirve para»: «“Apple iPhone 14 Pro”: esta variante ya es de ese modelo; no hace falta agregarlo». Uno que la variante ya tiene confirmado no se revisa, así que reimportar un archivo exportado no falla. Al confirmar se revisa otra vez: si el nombre cambió entretanto, la parte se rechaza como desactualizada (`IMPORT_STALE`). |
| «Compatibilidades por modelo» (`skipOverLimit`) | No se rechaza el lote: esas variantes quedan como estaban y vuelven en `ownModel[]`, igual que `overLimit[]`. Antes de confirmar, el panel pregunta cuáles son ya de cada modelo y muestra «Ya es de Apple iPhone 13: no se le agrega.». El resumen dice «1 ya es de ese modelo: no se le agrega.». |

**Rutas nuevas (solo leen):**

| Ruta | Entrada | Respuesta |
| --- | --- | --- |
| `POST /inventory/compatibilities/own-model-check` | `itemIds` (1 a 2.000, sin repetir) y `models` (1 a 10, `{modelId}` o `{brandName, modelName}`) | `models[]` en el mismo orden, cada uno con `itemIds` de las variantes que ya son de ese modelo. Un modelo que la cuenta no tiene se busca por el nombre escrito, como en los candidatos. 404 `VARIANT_NOT_FOUND` si alguna variante no es de la cuenta. |
| `GET /inventory/compatibilities/own-model` | — | `total` y `models[]` `{modelId, label, variants[{id, name, sku, product{id, name}}]}`: las compatibilidades (confirmadas o «sin confirmar») que hay hoy con el modelo de su propia variante. |

#### Las que ya existen

- **Contarlas en producción** (solo lectura): `npm run build` y `node dist/scripts/report-own-model-compatibilities.js` con la `DATABASE_URL` de producción. Lo ejecuta el dueño; nadie más consulta producción. Usa una transacción `READ ONLY` por cuenta e imprime solo ids de cuenta y conteos: `{accountsChecked, total, accounts[{ownerId, compatibilities, variants, models}]}`. No es una consulta SQL porque la regla vive en `model-match.ts`; en SQL sería otra regla y contaría otra cosa.
- **Quitarlas:** «Compatibilidades por modelo» muestra un aviso, «N variantes tienen su propio modelo en «También sirve para».», con los modelos y las primeras variantes, y el botón «Quitar las N». Las quita con `POST /inventory/compatibilities/remove` de I-10d: un lote por modelo y por cada 100 variantes, `WITHDRAWN` con su evento, reanudable con `version: 2`. No cambian nombres, precios ni existencias.

#### Despliegue simultáneo (compatibilidad propia)

Sin migración, en cualquier orden.
- **API nueva y panel anterior:** la ficha y el alta reciben el 409 y no guardan nada. El panel anterior no conoce el código y muestra el mensaje genérico «No se pudo completar la acción. Revisa los datos e intenta de nuevo.». La página por modelo sigue funcionando: la API deja fuera esas variantes y el panel anterior no lee `ownModel`, así que el resultado las cuenta como agregadas aunque no lo estén.
- **Panel nuevo y API anterior:** `own-model-check` y `own-model` responden 404. El panel no muestra el aviso ni la marca «Ya es de…» y la API anterior agrega como antes.

#### Quitar una variante (migración `20261219100000_inventory_item_archive`)

El dueño fijó la regla y la migración el 18/12/2026. Runbook: [despliegue-i-12.md](despliegue-i-12.md).

**Migración** aditiva, una transacción con `lock_timeout` de 5 s. Añade `inventory_items."archivedAt"` y `"archivedById"` (nulos; no son datos personales: el autor es el id de la cuenta) y la regla `inventory_items_archived_check`: las dos van juntas. No cambia ninguna fila: toda variante queda activa.

**Un solo botón, «Quitar variante»**, en la pestaña Ficha de cada variante. Antes de confirmar, el panel pide `GET /inventory/variants/:id/removal`, que no escribe, y explica qué pasará:

| La variante | Acción (`action`) | Qué se hace |
| --- | --- | --- |
| Nunca tuvo movimientos y nada la usa: ventas (también borradores), pedidos, órdenes de servicio, equipos con IMEI ni compatibilidades. Existencias en 0. | `DELETE`, «Se borrará» | Se borra con su precio y sus fotos propias; los archivos de las fotos van a la cola de Storage si nadie más los usa. |
| Su único movimiento es el alta inicial («Alta inicial» de la creación rápida, o la entrada de la importación que la creó), sin ventas, pedidos, órdenes ni IMEI. | `CORRECT_AND_ARCHIVE`, «Se corregirá el alta y se archivará» | En una sola operación: un ajuste a 0 con el motivo «Corrección de alta» (el alta no se borra) y la variante se archiva. |
| Cualquier otro historial. | `ARCHIVE`, «Se archivará» | Se archiva solo con disponibles, averiadas y en proveedor en 0. Si no, `blocked: "HAS_STOCK"` y el panel dice cuántas tiene y que las ajuste a 0 en Existencias. |
| Es la única variante activa de su producto. | `blocked: "LAST_VARIANT"` | No se quita: se archiva el producto completo. |

- **Desviación de la regla, aceptada por el dueño el 18/12/2026.** Una variante sin movimientos pero con compatibilidades registradas («También sirve para», también retiradas) se **archiva**, no se borra. Su historial (`compatibility_events`) es inmutable y no deja borrar la variante.
- **La vista previa** responde `{variantId, name, action, blocked, stock, damagedStock, atSupplierStock, stockVersion, history{movements, sales, orders, serviceOrders, units, compatibilities}}`.
- **`POST /inventory/variants/:id/remove`** recibe `{operationId, expectedAction, expectedStockVersion}`. Es idempotente, con recibo en `compatibility_operations` (`INVENTORY_VARIANT_REMOVE`).
  - Bloqueos, en este orden:
    1. `lockAccountForMoney`, porque la corrección mueve existencias.
    2. Identidad.
    3. Recibo.
    4. El producto `FOR UPDATE`.
    5. Todas sus variantes `FOR UPDATE`, para contar la última bajo bloqueo.
  - Calcula el plan otra vez. Si la acción o `stockVersion` cambiaron, responde 409 `REMOVAL_CHANGED` con el plan nuevo en `removal` y no hace nada. El panel muestra el plan nuevo antes de otra confirmación.
  - Otros errores: 409 `LAST_VARIANT`, 409 `VARIANT_HAS_STOCK` (con las tres existencias), 409 `VARIANT_ARCHIVED` y 404 `VARIANT_NOT_FOUND`.
  - Responde `{action, variantId, product}`.
- **`POST /inventory/variants/:id/reactivate`** recibe `{operationId}` y la devuelve como estaba: precio, existencias e historial sin cambios. Errores: 409 `VARIANT_NOT_ARCHIVED` y 409 `PRODUCT_ARCHIVED`.
- **La ficha** (`GET /inventory/products/:id` y la respuesta de cada escritura sobre el producto) trae aparte `archivedVariants[{id, name, sku, attributes, stock, damagedStock, atSupplierStock, archivedAt}]`. El panel las muestra plegadas en «Variantes quitadas (N)», con «Reactivar». Una lista o una búsqueda no trae el campo.

**Qué deja de ver o hacer una variante archivada:**

| Dónde | Cómo |
| --- | --- |
| Listas, búsqueda, cifras de Inventario, Inicio, Excel exportado, lista antigua de Vender (`/inventory/items`), CSV | Fuera: `"archivedAt" IS NULL`. `variants` y `summary` del producto solo cuentan las activas. |
| Tienda, carrito y pedidos públicos | Fuera de la tienda; en el carrito y en un pedido nuevo es `ARCHIVED` en `store-eligibility.ts`, como un producto archivado. |
| Ventas (`assertSellable`) | Un borrador que la tenía no se puede guardar ni confirmar, y un pedido con ella no se convierte: 409 `VARIANT_ARCHIVED` («Quítalo de la venta, o reactívalo…»). |
| Inventario | Entradas, salidas, ajustes, lotes, averiados, equipos, repuestos, precio, oferta, precio en bloque, fotos, datos de la variante y agrupar: 409 `VARIANT_ARCHIVED`. Convertir el producto a IMEI la lleva consigo si no tiene existencias (si no, `CONVERSION_ARCHIVED_WITH_STOCK`). |
| Excel | Una fila con su SKU o su nombre es un error `VARIANT_ARCHIVED`: «una variante que quitaste. Reactívala en su ficha de Inventario…». Si se archiva después de la vista previa, la parte queda desactualizada. |
| Compatibilidades por modelo, Servicio técnico (repuestos, productos, «Pasar a inventario») | Fuera de los candidatos; usarla responde `SERVICE_PART_ARCHIVED` / `SERVICE_PRODUCT_ARCHIVED`. |

**Sigue funcionando:** el historial y las devoluciones o anulaciones de ventas antiguas. Una devolución puede reponer existencias de una variante archivada. Sigue archivada, y «Variantes quitadas» muestra esas existencias para reactivarla.

**Despliegue simultáneo (quitar variante):**
- **API nueva y panel anterior:** el panel anterior no ve las archivadas, porque `variants` solo trae las activas, ni tiene el botón. Si una venta o un movimiento la usa, recibe 409 `VARIANT_ARCHIVED` con el mensaje en español en `message`. Ventas y la conversión de pedidos muestran el genérico «No se pudo completar la acción…».
- **Panel nuevo y API anterior:** la ficha no trae `archivedVariants`, así que el panel no muestra «Quitar variante» ni «Variantes quitadas». Si la vista previa respondiera 404 sin código, el diálogo dice «Esta acción todavía no está disponible…».
- **API anterior con la base migrada** (`rehearse:previous-api`): no lee ni escribe las columnas nuevas, y toda variante está activa.

### 9.22 I-14: hasta 30 modelos por variante, también en la ficha

Publicada el 22/12/2026 desde la rama `i-14`, **sin migración**. Corrige el fallo de producción «no se pueden poner más de 10 compatibilidades a una variante».

**Dónde estaba el 10.** Solo en el código; la base no cuenta compatibilidades por variante (`item_compatibilities` y `compatibility_sets` no tienen ni restricción ni trigger que las cuente, y `searchKey` es `TEXT` sin índice ni largo máximo):
- API: `VARIANT_MODELS_MAX = 10` en `catalog-api/src/services/item-compatibilities.ts`, puesto en I-10b por decisión del dueño del 14/12/2026 (9.16) para el alta rápida y «Agregar variantes». Lo usan:
  - el esquema de `compatibleModels` (`src/schemas/inventory-v2.schema.ts`);
  - la ruta del alta rápida, antes de leer el cuerpo (`src/routes/inventory-v2.routes.ts`);
  - el alta en el repositorio y las variantes de un Excel (`addModelsToVariants`), en `src/repositories/item-compatibilities.repository.ts`;
  - «Compatibilidades por modelo» (`skipOverLimit`, I-10c, 9.17), en el mismo repositorio;
  - el plan del Excel (`src/services/inventory-import-plan.ts`, I-11, 9.19).
- Además, `POST /inventory/compatibilities/own-model-check` aceptaba como mucho 10 modelos (`max(10)` en el esquema): ahora usa el mismo tope.
- Panel: `MODELS_MAX = 10` en `catalog-generator/lib/quick-models-ui.mjs` (alta rápida, «Agregar variantes» y «Compatibilidades por modelo»), el texto de `MODEL_LIMIT` en `lib/inventory-v2-ui.mjs` y un «el máximo es 10» escrito a mano en `ModelCompatibilityPage.tsx`.
- El Excel del panel no tenía tope propio: lo decide la API.
- La ficha («También sirve para» y «Agregar compatibilidad») no tenía tope.

**Lo que cambia:**
- **30 modelos por variante** en el alta rápida, «Agregar variantes», Excel y «Compatibilidades por modelo», contando los que ya tiene y los comunes. Una sola constante en la API (`VARIANT_MODELS_MAX`) y otra en el panel (`MODELS_MAX`).
- **La ficha también tiene tope** (decisión del dueño del 22/12/2026). `POST /inventory/compatibilities` sin `skipOverLimit` responde 409 `VARIANT_MODELS_FULL` (`max: 30` e `itemIds`: las variantes llenas) si una variante elegida ya tiene 30 modelos y el modelo no es uno de ellos. Se comprueba bajo el mismo bloqueo, antes de escribir: no se crea nada, ni el modelo nuevo. Confirmar uno «sin confirmar» no cuenta como otro. En la ficha, con 30 modelos el campo «Agregar modelo» se cambia por «Máximo 30 modelos por variante. Esta ya tiene 30: quita uno para agregar otro.». Si la ficha está atrasada, el rechazo de la API se muestra junto al campo.
- **Mensajes:** todos empiezan por «Máximo 30 modelos por variante». Alta rápida: «Máximo 30 modelos por variante: son 31, contando los que van para todas. Quita 1.». Excel: «quedaría con 31 modelos en «También sirve para». Máximo 30 modelos por variante». Por modelo: «… pasaría de 30 modelos en «También sirve para». Máximo 30 modelos por variante.».
- **Cuerpo del alta rápida:** 1,5 MB en la API (antes 512 kB), para 100 filas de 30 modelos con nombres largos. El proxy del panel sigue en 64 kB (nota de T-3): con modelos que ya existen va el id, y unas 40 filas de 30 modelos caben.

**Tiempo medido** (PostgreSQL 17 local, HTTP incluido):
- el alta rápida de 100 variantes con 30 modelos (3.000 compatibilidades, 303 modelos nuevos) tarda **9,5 s** (4,6 s con 10);
- una parte de Excel de 200 filas con 30 modelos cada una (6.000 compatibilidades) tarda **14,4 s**.

Las dos transacciones tienen 30 s de límite. En producción, con la base por red, una parte así de llena puede acercarse a ese límite.

**Despliegue simultáneo:**
- **API nueva y panel anterior:** el panel anterior sigue frenando en 10 en el alta rápida, Excel no cambia (lo decide la API) y por modelo deja fuera a las de 10. En la ficha, el modelo 31 recibe `VARIANT_MODELS_FULL`, que el panel anterior no conoce: dice «No se pudo completar la acción. Revisa los datos e intenta de nuevo.» y no escribe nada. Como el despliegue es simultáneo, solo lo vería una pestaña abierta desde antes.
- **Panel nuevo y API anterior:** el panel deja escribir hasta 30 y la API anterior responde `MODEL_LIMIT` con `max: 10`; el panel lee `max` y dice «Máximo 10 modelos por variante».

**Pruebas:**
- API, unitarias:
  - `inventory-v2.routes.test.ts`: 30 llegan al repositorio, 31 dan `MODEL_LIMIT` con su mensaje;
  - `inventory-import.test.ts`: 30 se aceptan y 31 se rechazan, contando el que ya tiene.
- API, PostgreSQL:
  - `test:simple-compatibilities-postgres`: ficha 30 sí y 31 no, también junto a otra variante, sin escribir nada; por modelo, la llena queda fuera; 100 × 30 en el alta rápida;
  - `test:inventory-import-postgres`: Excel con 30 sí, 31 no, uno más a una variante con 30 no, y la parte de 200 × 30.
- Panel:
  - `verify-item-compatibilities-ui.mjs` y `verify-model-compatibility-ui.mjs` (30 y 31, y los textos);
  - `test:inventory-browser`: el alta rápida con 31; en la ficha, el modelo 30 entra, el aviso reemplaza al campo y el rechazo de la API se ve junto al campo;
  - `test:model-compatibility-browser`: la variante con 30 queda fuera.

### 9.23 F2c-2b: las entradas con costo promedian

**Publicada** el 23/12/2026 desde la rama `f2c-2b`, con la migración `20261223100000_entry_average_cost` aplicada en producción por el dueño ([runbook](despliegue-f2c-2b.md)). La regla completa, los errores y la compatibilidad están en el [contrato de Compras, 20](purchases-contract.md#20-f2c-2b-toda-entrada-con-costo-promedia). En Inventario:

- **Ficha → Existencias → Entrada:** «Costo de cada uno (opcional)», con el costo antes y después mientras se escribe. Si el producto no tiene precio de venta, lo pide.
- **Ficha → Movimientos:** cada entrada con costo muestra cuánto costó cada unidad y cómo quedó el costo.
- **Importar Excel:** la revisión muestra por fila el costo antes y después y por qué.
- **Entrada de repuestos:** promedia en vez de reemplazar.
- **Alta rápida y «Agregar variantes»:** el costo del stock inicial queda en su movimiento.
- **«Editar costo» y la ficha:** siguen reemplazando.

### 9.24 F2c-5b: el IMEI de una compra anulada

**Publicada** el 23/12/2026 desde la rama `f2c-5b`, con la migración `20261223200000_release_voided_identity` aplicada en producción por el dueño ([runbook](despliegue-f2c-5b.md)). La regla completa está en el [contrato de Compras, 21](purchases-contract.md#21-f2c-5b-el-imei-de-una-compra-anulada-se-puede-volver-a-registrar). En Inventario:

- El IMEI y el serial son únicos entre los equipos que los ocupan. No los ocupa el que salió porque se anuló su compra; una baja por otra causa, sí.
- Volver a registrarlo crea un equipo nuevo. El anulado conserva su IMEI y su historial.
- La búsqueda abre el equipo que lo ocupa y dice aparte en qué compras anuladas estuvo.

### 9.25 F2c-7: devolver al proveedor

Una devolución saca existencias de «Disponible» o «En proveedor» con el origen `SUPPLIER_RETURN`, al costo con flete de la compra, y ajusta el costo de referencia con la regla de la anulación. Un equipo queda `WRITTEN_OFF` con el evento `SUPPLIER_RETURNED` y sigue ocupando su IMEI. Revertir crea los movimientos contrarios (`SUPPLIER_RETURN_REVERSED`). Lo averiado se envía primero al proveedor. Reglas, ejemplos y rutas: [contrato de Compras, 23](purchases-contract.md#23-f2c-7-devoluciones-al-proveedor-saldo-a-favor-y-costo-por-equipo).

## 10. Criterios de salida
- Ninguna lectura ni escritura cruza cuentas (pruebas con dos dueños en PostgreSQL desechable).
- Ventas, Cartera, lotes y publicaciones existentes siguen igual tras I-1 (mismas pruebas en verde).
- La comprobación «stock = suma del libro» se hace **por cubo**: `stock`, `damagedStock` y `atSupplierStock` = suma de las filas del libro de su cubo. Para `UNIT`, disponible = unidades `AVAILABLE`.
- Desde la fase de Catálogo, el precio vigente (con oferta) es el mismo en Vender y en la tienda para una misma variante y momento.
- Una baja registra la pérdida con su costo copiado. Un reclamo nunca crea una venta ni mueve dinero.
- La búsqueda encuentra por modelo compatible, atributo, SKU, código de barras e IMEI («13pro», «iphone13pro», «marmol»). Desde I-10, la tienda también encuentra por modelo compatible, nunca por SKU.

## 11. Preguntas abiertas
Ninguna.
