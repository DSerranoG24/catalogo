# F4-0: diagnóstico de Servicio técnico

Fecha: 15/12/2026. Rama `f4-0`, sobre `main` en `bc999bd`. Sin código de producto ni migraciones.
Contrato: [service-contract.md](service-contract.md). Consultas para el dueño: [sql/f4-conteos.sql](sql/f4-conteos.sql).

## 0. Resumen

- **Cobro: se recomienda la opción (a).** Al entregar, la orden crea una venta ya entregada con una **línea sin producto** enlazada a la orden. Inicio, Cartera, pagos mixtos, fiado, abonos y devoluciones funcionan con lo que ya existe.
- **Los anticipos no caben en la venta.** Una venta en borrador no admite pagos, y una confirmada no admite pagar más que su total, que aún no se conoce. Se recomienda guardarlos como **saldo a favor del cliente reservado para esa orden**. Por eso un anticipo exige cliente.
- **Hacen falta dos migraciones de esquema** (F4-1 y F4-5) **y un cambio de datos** (F4-7, archivar los servicios).
- **La privacidad (F4-8) pasa a F4-1**, porque `Agents.md` exige que entre con las tablas.
- El contrato necesita **11 ajustes** ([sección 12](#12-hallazgos-que-cambian-el-contrato)). Quedan **3 preguntas** para el dueño ([sección 13](#13-preguntas-para-el-dueño)).

### Cómo se comprobó

Se leyó el código y las migraciones. Además, en un PostgreSQL 17 local y desechable, con todas las migraciones aplicadas, se comprobó esto:

| Prueba | Resultado |
| --- | --- |
| Línea de venta sin producto (quitando solo el `NOT NULL`), con pago mixto y devolución | Aceptada por las reglas actuales de ventas y pagos |
| Pago en una venta en borrador | Rechazado: `SALE_PAYMENTS_NOT_TRACKED` |
| Pago mayor que el total en una venta confirmada | Rechazado: `SALE_PAYMENT_BALANCE_INVALID` |
| Reclamo de garantía `IN_SERVICE` → `CLOSED` | Rechazado: `WARRANTY_CLAIM_TRANSITION` |
| Movimiento de inventario con un origen nuevo | Rechazado por los CHECK actuales |
| Consultas 1 a 8 de `f4-conteos.sql` | Se ejecutan. La 9 lee una tabla propia de Supabase y no se pudo probar en local |

No se consultó producción. Las cifras reales salen de las consultas del dueño.

## 1. Cobro (contrato, sección 5)

### 1.1 Qué hay hoy

- `SaleLine.inventoryItemId` es obligatorio, y una venta no puede repetir artículo (`@@unique([saleId, inventoryItemId])`, [schema.prisma](../catalog-api/prisma/schema.prisma)).
- Inicio calcula ventas con `"Sale".total` y utilidad con `"SaleLine"."unitCost"`, **sin leer artículos** ([dashboard-summary.repository.ts:29-45](../catalog-api/src/repositories/dashboard-summary.repository.ts#L29)).
- Cartera lee ventas `TRACKED` y `DELIVERED` con cliente y su libro de pagos, **sin leer artículos** ([receivables.service.ts:30-61](../catalog-api/src/services/receivables.service.ts#L30)).
- **Hoy no existe una pantalla de caja.** Inicio cuenta la venta al confirmarla, aunque no esté pagada. La caja por día y por medio es de F5 y saldrá de los libros ([contrato de pagos, 7.5](sales-payments-cartera-contract.md#75-lo-que-leerán-f5-reportes-y-f3-recordatorios)).

### 1.2 Opciones

| | (a) Línea sin producto | (b) Artículo interno oculto | (c) Documento de cobro propio |
| --- | --- | --- | --- |
| Qué es | Una venta normal con una línea que apunta a la orden | Un producto «Servicio técnico» por cuenta, escondido | Un tercer tipo de documento, junto a la venta y la deuda inicial |
| A favor | Reutiliza pagos, fiado, abonos, devoluciones, Inicio e Historial. El costo interno va en `unitCost` y la utilidad sale sola. Un tiquete puede mezclar productos y servicio | Casi sin migración | Taller y Ventas quedan separados |
| En contra | Todo lector de líneas debe aceptar una línea sin artículo | Conserva lo que D12 quiere retirar. Solo cabe un servicio por venta. Hay que esconder el artículo en todas las pantallas, Excel, conteos y archivado. El costo copiado sería el del artículo, no el de la orden | Duplica pagos, devoluciones, vencimientos y saldo a favor. Hay que unirlo a mano en Inicio, Cartera, cliente, cierre y F5 |
| Migración | Pequeña: una columna pasa a admitir nulo, otra se añade y un CHECK | Una fila por cuenta y una marca | Grande: tablas, CHECK y triggers de dinero |
| Riesgo | Medio, acotado y fácil de probar | Medio y permanente | Alto: es una segunda lógica de dinero, lo que el contrato pide evitar |

**Recomendación: (a).**

### 1.3 Cómo queda la línea

- `inventoryItemId` pasa a admitir nulo. Se añade `serviceOrderId`.
- CHECK: o hay artículo y no hay orden, o hay orden y no hay artículo. Con orden: cantidad 1, sin rebaja, sin precio de lista y sin oferta.
- `itemName` = descripción del trabajo; `sku` = `OS-0001`; `unitPrice` = total a cobrar; `unitCost` = repuestos + colega; `commercialTermsVersion` = 0 («sin ficha»).
- `SaleLine` no tiene dueño propio, así que un trigger debe comprobar que la orden y la venta son de la misma cuenta.
- Si el total es 0 (garantía o diagnóstico gratis), **no se crea venta**: la orden se entrega sin cobro.

### 1.4 Funcionamiento

| Caso | Cómo funciona |
| --- | --- |
| **Cobro al entregar** | Una transacción: la orden pasa a `DELIVERED`, se crea la venta `TRACKED` y entregada, se registran los pagos y, si queda saldo, nace la deuda. La venta se fecha el día de la entrega. |
| **Pago mixto** | Igual que en Vender: varias entradas `PAYMENT` con su medio. |
| **Anticipo** | Entrada nueva `SERVICE_ADVANCE` en `customer_credit_entries`, con su medio de pago y la orden. Suma al saldo a favor, pero queda **reservada** para esa orden. Exige cliente. |
| **Anticipo al entregar** | Se usa como saldo a favor en la venta (`USED` + `CREDIT_USE`), por el camino que ya existe. Si el anticipo supera el total, lo que sobra queda libre como saldo a favor o se devuelve con «Devolver dinero». |
| **Se cancela o no se repara** | Se cobra el diagnóstico si lo hubo. El resto del anticipo deja de estar reservado. No se necesita otra lógica de devolución. |
| **Anticipo mal registrado** | `REVERSAL` con motivo, si todavía no se usó. |
| **Fiado** | El que existe (`creditAmount`), con cliente, cupo y vencimiento. Un ajuste de la cuenta lo permite; por defecto, no. La regla la aplica el servidor. |
| **Saldo a favor anterior** | Se usa igual que en una venta. |
| **Anular después de entregar** | Se registra la devolución de la línea. Si estaba fiada, baja la deuda; si estaba pagada, el dinero pasa a saldo a favor, o se devuelve cuando no hay cliente. La orden sigue `DELIVERED` y muestra «Cobro anulado». |
| **Precio mal cobrado** | La línea tiene cantidad 1, así que no admite devolución parcial. Hace falta «Corregir cobro»: anula y vuelve a cobrar en una sola operación. Por eso una orden puede tener más de una venta en su historia, y la orden guarda cuál es la vigente. |

**Por qué no crear la venta al recibir el equipo.** Necesita un total que aún no existe. Además, Inicio la contaría como venta del día de la recepción.

**Por qué no una tabla propia de anticipos.** Habría que pasar después ese dinero a la venta: el cobro quedaría con fecha de entrega y no con la del anticipo, o F5 lo contaría dos veces.

### 1.5 Qué hay que cambiar (F4-5)

1. **Saldo a favor.** Tres cálculos tratan cada tipo de entrada por su nombre y hay que cambiarlos juntos:
   - [receivables.service.ts:78](../catalog-api/src/services/receivables.service.ts#L78);
   - [sale-payment.ts:56-58](../catalog-api/src/services/sale-payment.ts#L56);
   - el trigger `customer_credit_balance_trigger`.

   Con un tipo desconocido, los dos en SQL sumarían y el de TypeScript restaría. La cuenta del cliente en Cartera también debe mostrar el anticipo.
2. **Reserva.** `recordPayments`, el cruce de saldo y «Devolver dinero» deben usar el saldo disponible: el saldo menos los anticipos de otras órdenes abiertas.
3. **Lectores de líneas:** confirmar, cancelar y devolver ([sale.service.ts](../catalog-api/src/services/sale.service.ts)); garantías al entregar y abrir reclamo ([warranty.service.ts:32-47](../catalog-api/src/services/warranty.service.ts#L32)). Un reclamo sobre una línea de taller se lleva a la orden (sección 9).
4. **Devolución de un servicio.** Hoy la devolución «revendible» también resta el costo de la utilidad. En una reparación, ese costo ya se gastó: el servidor debe registrar siempre la línea como no revendible.
5. **Costos sin venta.** Una garantía o un equipo sin arreglo pueden tener repuestos y colega, pero no generan venta. Inicio no vería ese costo. Se propone sumar a la utilidad los «costos del taller sin cobro» (pregunta 2).
6. **Panel abierto durante el despliegue.** [sales-ui.mjs:51](../catalog-generator/lib/sales-ui.mjs#L51) exige que cada línea tenga artículo. Con el panel anterior, una sola venta de taller haría fallar la lista del Historial. El panel tolerante debe publicarse **antes** (en F4-4).
7. **Volver atrás.** Cuando existan ventas de taller, la API anterior a F4-5 no podrá leerlas. La creación debe activarse solo después de comprobar el despliegue.

**Doble conteo que el código no puede evitar:** si el dueño registra en Gastos lo que paga al colega y también en la orden, la utilidad lo resta dos veces. La pantalla debe avisarlo. Pasa lo mismo si registra como gasto la compra de repuestos.

## 2. Servicios existentes (sección 9)

### 2.1 Cuántos hay

El dueño ejecuta [sql/f4-conteos.sql](sql/f4-conteos.sql): referencias por estado y cuenta, ventas y líneas con su total, devoluciones, ventas abiertas, garantías y reclamos. No muestra nombres ni identificadores.

### 2.2 Qué pasa si se archivan

| Parte | Efecto |
| --- | --- |
| Historial, Cartera y utilidad | **Nada se rompe.** Leen la copia que guarda la línea, no el producto. |
| Devolver o cancelar una venta anterior | **Sigue funcionando.** Busca el artículo por id y por tipo, sin mirar si está archivado. Por eso se archivan y **no se cambian de tipo**. |
| Borradores y ventas confirmadas sin entregar | **Se pueden terminar.** La confirmación no comprueba el archivado. |
| Garantías y reclamos abiertos | Se conservan. Hoy ya no se puede resolver con cambio, porque un servicio no tiene existencias. |
| Búsqueda en Vender | Dejan de salir (`p.status = 'ACTIVE'`, [inventory-v2.repository.ts:148](../catalog-api/src/repositories/inventory-v2.repository.ts#L148)). Es lo que se busca. |
| Inventario | Siguen en «Archivados». El chip «Servicios» queda vacío y se retira. |
| Inicio, «agotados» | **Error que ya existe:** Inicio cuenta cada servicio como agotado, archivado o no, porque no mira el tipo ([dashboard-summary.repository.ts:67-71](../catalog-api/src/repositories/dashboard-summary.repository.ts#L67)). Inventario sí lo excluye. Se corrige en F4-3, junto con los repuestos. |

### 2.3 Dónde cerrar la creación

El formulario rápido, `POST /inventory/products`, el alta rápida y **la importación de Excel de I-11**, que también crea servicios ([inventory-import-plan.ts:72](../catalog-api/src/services/inventory-import-plan.ts#L72)). El valor `SERVICE` se conserva para leer el historial.

El archivado cambia datos reales: será un script propio, con conteo previo, que el dueño ejecuta después de publicar el código.

### 2.4 Cómo se reemplaza el botón de Vender

- **Vender no tiene un botón de servicios.** Los servicios salen mezclados en la búsqueda y las tarjetas, con precio editable ([SellPanel.tsx:343](../catalog-generator/components/sell/SellPanel.tsx#L343)). Se añade «Servicio rápido» junto a la búsqueda.
- Pide descripción y precio, y agrega una línea al tiquete. Al cobrar, la misma transacción crea la orden `QUICK` entregada y la venta.
- Así se puede cobrar en un solo tiquete un forro y pasar música, como hoy. Solo la opción (a) lo permite sin trucos.
- Los borradores guardados con servicios antiguos se siguen abriendo y cobrando.

## 3. Repuestos (3.2)

### 3.1 Cómo marcarlos

| Opción | Valoración |
| --- | --- |
| **Columna `internalUse` en `inventory_products`** (recomendada) | Aditiva, con `false` por defecto. El tipo sigue siendo «por cantidad» y valen stock, entradas, Excel y compatibilidades. CHECK: solo en referencias `QUANTITY`. |
| Tipo nuevo `PART` | Obliga a revisar cada decisión por tipo, en la API y en el panel, para hacer casi lo mismo que `QUANTITY`. |
| Categoría reservada | Frágil: la categoría se edita, se borra y se importa. Un descuido publicaría un repuesto. |

### 3.2 Dónde se excluyen

| Lugar | Cambio |
| --- | --- |
| Tienda, carrito y pedidos | Motivo nuevo en [store-eligibility.ts](../catalog-api/src/services/store-eligibility.ts), que ya reúne la regla |
| Destacados, banners y métricas | [owner-store.repository.ts:26 y 114](../catalog-api/src/repositories/owner-store.repository.ts#L26), [catalog-banner.repository.ts:9](../catalog-api/src/repositories/catalog-banner.repository.ts#L9), [admin-metrics.repository.ts:17](../catalog-api/src/repositories/admin-metrics.repository.ts#L17) |
| Vender | La búsqueda **y** el guardado del borrador ([sale-customer.ts:97](../catalog-api/src/services/sale-customer.ts#L97)). Sin la segunda, la API aceptaría vender un repuesto si se envía su id. |
| Inventario | Lista, resumen, valor y alertas aparte. «Agrupar» no puede mezclar un repuesto con un producto. |
| Inicio y Excel | Conteos separados; archivo propio de repuestos |

### 3.3 Cómo se descuentan

- Tabla `service_order_parts`: orden, artículo, cantidad y costo copiado al usarlo.
- `inventory_movements` gana `serviceOrderId` y el origen `SERVICE_ORDER`, con dos papeles: uso (salida) y regreso (entrada). Hay que ampliar los CHECK de origen y de referencias, como hizo I-6 con `WARRANTY`.
- **Compensación:** el regreso es un movimiento contrario, nunca un borrado. Solo se ofrece si el repuesto no se instaló. Si se instaló o se dañó, queda como costo.
- El costo es el de referencia de ese momento. El costo real de compra depende de F2c.
- Después de entregar, los repuestos ya no cambian, porque su costo quedó copiado en la venta.

## 4. Equipos de clientes y unidades propias

### 4.1 Dónde se guarda el IMEI

En la propia orden (`deviceImei`, `deviceSerial`), **sin unicidad**: el mismo equipo puede volver varias veces. No se crea una unidad de inventario, así que no choca con `inventory_units`. Un índice por cuenta permite buscarlo. Si el IMEI coincide con un equipo vendido por la cuenta, la pantalla lo muestra con su venta y su garantía.

### 4.2 «Pasar a inventario»

| Caso | Qué hacer |
| --- | --- |
| IMEI nuevo en la cuenta | Crear la unidad con condición usada, costo de compra 0 y enlace a la orden |
| **IMEI de un equipo que la cuenta ya vendió** | No se puede crear: el IMEI es único aunque la unidad esté `SOLD`. Debe **reingresar la misma unidad** (`SOLD` → `AVAILABLE`) y cerrar su vínculo abierto con la venta anterior. Requiere un motivo nuevo en `sale_line_units` y una acción nueva en los eventos. |
| La unidad existe, dada de baja | Estado final hoy. Se propone no permitirlo y ofrecer «para piezas». |
| **Sin IMEI** | La unidad exige un IMEI de 14 a 16 dígitos. Entra como producto por cantidad o como repuesto «para piezas». |

**Costo 0:** la utilidad usa el costo de referencia de la variante, no el de la unidad ([sale-customer.ts:122](../catalog-api/src/services/sale-customer.ts#L122)). Si el equipo se agrega a una variante que ya tiene costo, su venta no mostrará costo 0. Por eso debe entrar en una referencia propia con costo 0, por ejemplo «Galaxy A36 (abandonado OS-0142)».

### 4.3 `IN_SERVICE` en unidades propias

`IN_SERVICE` **no existe** como estado de unidad. Solo existe en los reclamos de garantía. Para las unidades ya hay un estado sin uso, **`IN_REPAIR`**: cuenta como averiado, y la base permite entrar, salir y volver a disponible.

- **Equipo vendido que vuelve por garantía:** es del cliente. La unidad sigue `SOLD` y no se mueve el stock. Solo cambia el reclamo.
- **Equipo propio averiado que va al taller:** `DAMAGED` → `IN_REPAIR` → `AVAILABLE`, con la orden enlazada y acciones de evento nuevas. Los repuestos serían costo del equipo. El contrato no lo pide como flujo: se propone preparar la base y dejar la pantalla para después.

## 5. Contraseña o patrón

| Tema | Propuesta |
| --- | --- |
| Algoritmo | AES-256-GCM con `node:crypto`, sin dependencias. IV aleatorio de 12 bytes por valor. La cuenta y la orden van como datos autenticados: el texto cifrado de una orden no sirve en otra. |
| Formato | `v1.<clave>.<iv>.<etiqueta>.<cifrado>`, en una columna aparte |
| Clave | Variable nueva en Render, **`SERVICE_SECRET_KEYS`**: `k1:<32 bytes en base64>`. La genera y guarda el dueño, con copia en su gestor de contraseñas. Yo no la leo ni la creo. |
| Si falta | La API arranca igual. Solo se desactiva este campo (`503 SERVICE_SECRET_UNAVAILABLE`). |
| Rotación | `k2:…,k1:…`: la primera cifra, las demás descifran. `k1` se quita cuando ninguna orden abierta la use; las cerradas ya no tienen contraseña. |
| Si se pierde | Esas contraseñas no se recuperan. Se le pregunta otra vez al cliente. |
| Borrado | En la misma transacción que entrega, abandona **o cancela**. Un CHECK lo garantiza: en un estado final, la columna es nula. El cierre de cuenta y «Anonimizar cliente» también la borran. |
| Copias de seguridad | El texto cifrado sigue en las copias de Supabase hasta que venzan. Sin la clave de Render no se puede leer. |

**Cómo evitar que se filtre:**

- Las listas y el detalle devuelven solo `hasUnlockCode`. Para verla hay una petición propia, sin caché, que deja un evento («se consultó la contraseña») sin el valor.
- El registro de errores no escribe cuerpos, mensajes ni URL desde S-2 ([safe-log.ts](../catalog-api/src/utils/safe-log.ts)).
- **Tampoco puede entrar en `requestHash`.** Es un SHA-256 sin clave, y un PIN de 4 dígitos se adivina probando 10.000 valores. Se guarda en una operación aparte cuyo hash lleva solo «se envió contraseña: sí o no».
- No entra en el PDF, WhatsApp, Excel ni la búsqueda.
- Prueba: sembrar un valor único y comprobar que no aparece en ninguna tabla, log ni respuesta.

## 6. Fotos

**Se reutiliza el mecanismo de inventario**, con tabla y carpeta propias: `service_order_photos` y `<cuenta>/service/<orden>/<archivo>`.

- **Actualización (P-2, 15/12/2026):** las fotos nuevas de `<cuenta>/service/…` van al bucket privado `vitrinaya-private` de Cloudflare R2, con enlaces de 10 minutos como máximo. F4-2 usa `newFileId`, `uploadInventoryImage` y `createPrivatePhotoUrls` ([fotos de productos, P-2](product-photos.md#p-2-fotos-en-cloudflare-r2-rama-p-2-sin-publicar-sin-migración)). Los dos puntos siguientes describen cómo era antes.
- **Bucket.** La aplicación usa uno solo, `product-images`, siempre con enlaces firmados o lectura autenticada. Según el código, se trata como privado, pero eso solo lo confirma Supabase: consulta 9, esperado `public = false`. **Si sale `true`, hay que parar**: ningún dato de clientes debería ir allí.
- No hace falta un segundo bucket. La cola de limpieza rechaza cualquier otro ([product-image-cleanup-worker.ts:16](../catalog-api/src/services/product-image-cleanup-worker.ts#L16)) y el cierre de cuenta recorre solo este.
- **Enlaces:** 10 minutos. El valor por defecto es 1 hora. Solo para quien abre la orden.
- **Límites:** 8 por orden, contadas con la orden bloqueada; 5 MB; JPG, PNG o WebP, comprobando el contenido. El panel ya las reduce y las vuelve a codificar, lo que quita la ubicación GPS.

**Tres cambios obligatorios antes de subir la primera foto:**

1. La carpeta, en las rutas permitidas ([storage-path.ts:6](../catalog-api/src/services/storage-path.ts#L6)). Si no, la limpieza no las puede borrar.
2. La tabla, en las referencias de huérfanos ([storage-orphans.repository.ts:9-15](../catalog-api/src/repositories/storage-orphans.repository.ts#L9)). Si falta, la herramienta de `/admin` ofrecería **borrar fotos que están en uso**.
3. `<cuenta>/service`, en las carpetas del cierre ([account-closure-worker.ts:15](../catalog-api/src/services/account-closure-worker.ts#L15)). Si falta, quedarían fotos de clientes después de cerrar.

## 7. Numeración

Un contador como el de cotizaciones, pero **por cuenta**; el de cotizaciones es por catálogo.

- Tabla `service_settings`, una fila por cuenta, con `lastOrderNumber` y los ajustes: permitir fiado (no), recordatorio (15 días), abandono (90 días) y condiciones impresas.
- El número se toma con `UPDATE … RETURNING` en la misma transacción que crea la orden, después de `lockAccountForMoney`. Si la creación falla, el contador también vuelve atrás: no quedan huecos ni duplicados. Una secuencia de PostgreSQL sí dejaría huecos.
- `UNIQUE (ownerId, number)` como segunda barrera. Se muestra con 4 cifras como mínimo; después sigue `OS-10000`.
- La numeración es única para reparaciones, servicios rápidos y garantías. Las órdenes canceladas conservan su número.

**Orden de bloqueo** (se añade a `Agents.md` en F4-1): pedido → cliente → venta o deuda inicial → reclamo → **orden de servicio** → gastos → lote → artículos → unidades. Toda escritura de una orden empieza con `lockAccountForMoney`.

## 8. Privacidad

«Texto anónimo» es `privacy_text(id)`, como en S-3. Todo entra en la migración de F4-1, en `ACCOUNT_PRIVACY_STEPS`, en `customer-privacy.service.ts` y en `privacy-fixture.ts`.

| Tabla | Columna | Cierre de cuenta | Anonimizar cliente |
| --- | --- | --- | --- |
| `service_orders` | `customerNameSnapshot` | «Cliente anónimo» | Igual |
| | `customerPhoneSnapshot` | Nulo | Igual |
| | `unlockSecret` | Nulo | Igual |
| | `deviceImei`, `deviceSerial` | Nulo | Nulo (pregunta 3) |
| | `reportedFault`, `intakeNotes`, `accessoriesNote`, `workDescription` | Texto anónimo | Igual |
| | `approvalNote`, `cancelReason`, `warrantyNote` | Texto anónimo | Igual |
| | `colleagueName` (dato de un tercero) | Texto anónimo | Se conserva: no es del cliente |
| `service_order_events` (inmutable) | `reason` | Texto anónimo | Igual |
| `service_order_notes` (inmutable) | `body`, interna o para el cliente | Texto anónimo | Igual |
| `service_order_photos` | Fila y archivo | Se borran | Se borran |
| `service_order_parts` | `reason` | Texto anónimo | Igual |
| `inventory_movements` | `reason` de origen `SERVICE_ORDER` | Ya cubierto | Añadir |
| `"SaleLine"` | `itemName` de una línea de taller | Texto anónimo | Igual |
| `customer_credit_entries` | Anticipos: `methodNote`, `reference`, `reason` | Ya cubierto | Ya cubierto |
| `service_settings` | Condiciones impresas | Se borra la fila | No aplica |
| Copia del vendedor en la orden | Nombre, teléfono, dirección y NIT del negocio | Nulo | Se conserva |

Marca, modelo, color, estado físico, importes, fechas y estados se conservan.

- **Recibos:** se reutiliza `compatibility_operations`, como hacen Inventario y Garantías; el cierre ya la limpia. Solo guardan ids, estados y cantidades.
- **Anonimizar** debe bloquearse si el cliente tiene órdenes abiertas (`CUSTOMER_HAS_OPEN_DOCUMENTS`). Un anticipo sin usar ya lo bloquea por saldo.
- **Cerrar la cuenta** debe avisar de las órdenes abiertas, con confirmación: son equipos ajenos en el local.

## 9. Garantías

- El contrato define dos tipos, `REPAIR` y `QUICK`, pero la sección 6 habla de una orden «de tipo garantía». Se añade **`WARRANTY`**. Nace de una orden anterior **o** de un reclamo de I-6, exactamente uno (CHECK). Enlaces: `originOrderId` y `warrantyClaimId`, con FK compuesta por cuenta.
- **Desde un producto vendido:** «Enviar a servicio técnico» crea la orden y pasa el reclamo de `OPEN` a `IN_SERVICE`, en una transacción. Una sola orden abierta por reclamo.
- **Hoy `IN_SERVICE` no tiene salida en la base** ([migración de I-6, línea 226](../catalog-api/prisma/migrations/20261204100000_warranties/migration.sql#L226)). La migración de F4-1 debe añadir:
  - `IN_SERVICE` → `CLOSED`: reparado y entregado;
  - `IN_SERVICE` → `OPEN`: no tuvo arreglo, o se canceló la orden. Vuelven a estar disponibles el cambio y el rechazo.
- También debe permitir guardar la resolución al salir de `IN_SERVICE`; hoy solo se puede desde `OPEN`.
- **Garantía de una reparación:** los días y la fecha final se guardan en la orden, no en `sale_line_warranties`, que exige un artículo. Se calculan con el día de Bogotá, como en I-6.
- La orden de garantía no cobra. Si aparece un daño distinto que sí se cobra, se abre una reparación normal enlazada.

## 10. Riesgos

| Riesgo | Cómo se controla |
| --- | --- |
| Error en dinero al cambiar el saldo a favor | F4-5 va sola, con sus pruebas de PostgreSQL y las 22 suites actuales |
| Entregar sin poder cobrar | F4-4 no activa «Entregar y cobrar»: se activa con F4-5. El dueño pidió mostrar Servicio técnico desde F4-4 (16/12/2026), con «Entregar» desactivado |
| Fotos en uso borradas como huérfanas | Los tres cambios de la sección 6 van en el mismo despliegue que las fotos |
| Contraseñas en recibos o logs | Sección 5, con prueba de valor sembrado |
| Vender o publicar un repuesto | La regla va en el servidor, con una prueba por cada lugar de 3.2 |
| PDF por WhatsApp | `wa.me` no adjunta archivos. Un enlace público expondría nombre, teléfono e IMEI. Se propone texto por WhatsApp y compartir el PDF desde el teléfono. F4-4 no crea ningún enlace público |
| Abandono con anticipo | El contrato no lo regula. Se propone que el anticipo siga como saldo a favor hasta que el dueño decida |

## 11. Fases ajustadas

| Fase | Contenido | Migración | Cambio frente al contrato |
| --- | --- | --- | --- |
| F4-0 | Este diagnóstico | No | — |
| R4 | Maqueta | No | Añadir: tipo garantía, orden sin cliente, «Corregir cobro» y anticipo reservado |
| **F4-1** | Esquema: órdenes, eventos, bitácora, fotos, repuestos, ajustes y numeración. Origen de movimientos, acciones de unidades, salidas de `IN_SERVICE` **y privacidad completa** | **Sí** | Absorbe F4-8 y lo que F4-6 necesita de la base |
| F4-2 | API: recibir, estados, presupuesto, bitácora, fotos y contraseña | No | El dueño crea la variable en Render |
| F4-3 | Repuestos: pantalla, exclusiones y uso en órdenes. Corrige los «agotados» de Inicio | No | — |
| F4-4 | Interfaz y comprobantes. Historial tolerante a líneas sin producto | No | Sin cobro todavía |
| **F4-5** | Cobro, anticipos, fiado y utilidad. Se activa Servicio técnico | **Sí** | Pasa de «Posible» a **Sí** |
| F4-6 | Colega, garantía, recordatorios, abandono y «Pasar a inventario» | No | Su base va en F4-1 |
| F4-7 | Retiro de «Servicio», también en Excel, y «Servicio rápido» en Vender | **Datos** | Script de archivado que ejecuta el dueño |
| ~~F4-8~~ | Privacidad | — | Se elimina: va en F4-1 |

F4-7 debe ir después de F4-5: sin el cobro no hay con qué reemplazar los servicios.

**F4-1 implementada y publicada** (`9a7f69c`, 16/12/2026). Diferencias con esta propuesta:

- `service_order_parts` se llama `service_order_costs` y guarda repuestos y colegas (`PART`, `COLLEAGUE`). `colleagueName` está ahí, no en la orden.
- Al cerrar la cuenta, IMEI y serial pasan al código anónimo de S-3, no a nulo. Al anonimizar un cliente sí quedan nulos.
- Las columnas de la venta (`"SaleLine"`) quedan para F4-5.

## 12. Hallazgos que cambian el contrato

1. **F4-8 pasa a F4-1** (regla de `Agents.md`).
2. **F4-5 necesita migración** con seguridad.
3. **«Cuenta en la caja»** (sección 5): hoy no hay caja. Cuenta en ventas, utilidad y Cartera; la caja llega con F5.
4. **Anticipo y fiado exigen cliente.** Un servicio rápido de mostrador, como el de la maqueta, va sin cliente y se paga completo. La sección 3.1 debe permitir la orden `QUICK` sin cliente.
5. **Falta el tipo `WARRANTY`** en la sección 3.1.
6. **`IN_SERVICE` no existe en las unidades** (sección 10): se usa `IN_REPAIR`, y un equipo vendido sigue `SOLD`.
7. **«Pasar a inventario»:** un equipo vendido antes por la cuenta reingresa; sin IMEI no puede ser unidad; el costo 0 necesita referencia propia.
8. **La contraseña también se borra al cancelar.** La sección 3.1 solo menciona entregar y abandonar; la 11 dice «al cerrar».
9. **«Corregir cobro»** hace falta para un precio mal cobrado después de entregar.
10. **Excel de I-11 también crea servicios:** F4-7 debe cerrarlo. Además, el botón de servicios que menciona la sección 9 no existe en Vender.
11. **Costo de órdenes sin cobro** y **abandono con anticipo**: el contrato no los regula.

## 13. Preguntas para el dueño

1. **¿Apruebas el cobro propuesto?** La entrega crea una venta con una línea de la orden, y el anticipo queda como saldo a favor reservado para esa orden, así que pide registrar al cliente. *Recomendado: sí.*
2. **¿Los costos de órdenes que no se cobran deben bajar la utilidad de Inicio?** Por ejemplo, el repuesto de una garantía. *Recomendado: sí; si no, la ganancia del mes se ve más alta de lo que fue.*
3. **Al «Anonimizar cliente», ¿se borra el IMEI de los equipos que trajo a reparar?** En los equipos vendidos decidiste conservarlo. *Recomendado: borrarlo, porque el equipo nunca fue de la tienda. La contra es que ya no se podría comprobar por IMEI una garantía vigente de esa reparación.* **Respuesta (15/12/2026): se borra, con aviso si hay una garantía vigente.**
