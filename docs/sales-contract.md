# Contrato de Ventas — implementación vigente

Versión 2.3, 22 de diciembre de 2026 (F2c-2: un cambio solo de costo no invalida el borrador, [sección 18](#18-un-cambio-solo-de-costo-no-invalida-el-borrador-f2c-2)); antes, 2.2 del 4 de diciembre (V-1: precio rebajado con motivo, [sección 15](#15-precio-rebajado-con-motivo-v-1)) y 2.1 del 24 de noviembre. Describe lo que hace el código del repositorio, no una propuesta. Donde el código y la versión 1.1 (17 de noviembre, diseño previo) difieren, manda el código; las diferencias están en la [sección 12](#12-diferencias-con-la-versión-11), y los cambios respecto a la 2.0 en la [sección 14](#14-cambios-de-la-versión-21). No autoriza migraciones, despliegues ni operaciones en producción.

Código: [rutas](../catalog-api/src/routes/sales.routes.ts), [servicio](../catalog-api/src/services/sale.service.ts), [borradores y clientes](../catalog-api/src/services/sale-customer.ts), [hash de operaciones](../catalog-api/src/services/sale-operation-hash.ts), [esquemas Zod](../catalog-api/src/schemas/sales.schema.ts), [conversión de pedidos](../catalog-api/src/controllers/order.controller.ts) y [Prisma](../catalog-api/prisma/schema.prisma).

## 1. Alcance

Módulo privado de ventas presenciales por cuenta, sobre la única bodega implícita (los artículos de inventario del propietario). Incluye borradores, ficha comercial, descuento fijo por unidad (desde V-1, el precio final con su motivo obligatorio), confirmación (opcionalmente con entrega inmediata), entrega, cancelación de ventas confirmadas con compensación de stock, **devoluciones parciales y acumulativas** de ventas entregadas y conversión explícita de un pedido del catálogo en venta.

No incluye pagos, saldos ni cartera, reembolsos, facturación electrónica, impuestos (no hay `taxMode`), reservas, varias bodegas, cantidades fraccionarias, entregas parciales, FIFO ni valorización contable.

## 2. Invariantes que aplica el código

1. El propietario sale de la sesión. Toda lectura y escritura filtra por `userId`; un ID ajeno responde como inexistente.
2. Un borrador no reserva ni modifica stock.
3. Confirmar descuenta todas las líneas en una transacción. Si una línea no tiene stock o cambió su ficha comercial, no se escribe nada.
4. Entregar no descuenta otra vez. Confirmar con `deliverImmediately: true` hace ambas cosas en el mismo commit.
5. Precios, descuentos, subtotales y totales los calcula el servidor; el cliente solo envía cantidades y el descuento unitario o, desde V-1, el precio final por unidad con su motivo (sección 15).
6. Después de confirmar no se editan líneas ni instantáneas. Entrega, cancelación y devolución cambian estado y añaden movimientos; no reescriben importes.
7. Las correcciones físicas son movimientos de inventario vinculados a la venta y su línea.
8. **Solo se cancela una venta `CONFIRMED`.** Una venta entregada se corrige únicamente con devoluciones.
9. Ninguna línea puede devolverse por encima de lo vendido, sumando todas sus devoluciones.
10. Toda mutación lleva `operationId` (identidad de la intención) y queda registrada en `"SaleOperation"`.
11. Cerrar la cuenta no borra ni transforma ventas.

## 3. Estados y transiciones

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> CONFIRMED: confirm / OUT de todas las líneas
    DRAFT --> DELIVERED: confirm con deliverImmediately / OUT de todas las líneas
    CONFIRMED --> DELIVERED: deliver / sin movimiento
    CONFIRMED --> CANCELLED: cancel / IN compensatorio por línea
    DELIVERED --> DELIVERED: returns parcial / IN solo de lo revendible
    DELIVERED --> RETURNED: returns que completa lo vendido / IN solo de lo revendible
    CANCELLED --> [*]
    RETURNED --> [*]
```

| Origen | Acción | Destino | Comprobaciones y efecto | Error si no procede |
| --- | --- | --- | --- | --- |
| `DRAFT` | `PATCH /sales/:id` | `DRAFT` | Reemplaza todas las líneas, recalcula y sube la versión. Sin stock. | `INVALID_TRANSITION` si no es borrador; `VERSION_CONFLICT` |
| `DRAFT` | `confirm` | `CONFIRMED` o `DELIVERED` | Stock suficiente, misma versión de ficha comercial y mismo precio vigente en cada línea; `OUT` por línea. | `VERSION_CONFLICT`, `STOCK_INSUFFICIENT`, `PRICE_CHANGED` |
| `CONFIRMED` | `deliver` | `DELIVERED` | Solo fecha y versión. | `INVALID_TRANSITION` |
| `CONFIRMED` | `cancel` | `CANCELLED` | Motivo de 3 a 300 caracteres; `IN` por la cantidad íntegra de cada línea. | `INVALID_TRANSITION` (también si la venta está `DELIVERED`) |
| `DELIVERED` | `returns` | `DELIVERED` o `RETURNED` | Cualquier subconjunto de líneas y cantidades; nunca más de lo pendiente por línea. Pasa a `RETURNED` (con `returnedAt`) cuando todas las líneas quedan devueltas por completo. | `INVALID_TRANSITION`, `RETURN_EXCEEDS_SOLD`, `RETURN_LINE_DUPLICATE`, `RETURN_LINE_NOT_FOUND` |

Un borrador **no** se puede cancelar (`INVALID_TRANSITION`) y no hay acción para descartarlo. No existe vuelta a borrador.

La base de datos aplica la misma máquina de estados con el trigger `sale_status_transition_guard`: solo permite `DRAFT → CONFIRMED | DELIVERED`, `CONFIRMED → DELIVERED | CANCELLED` y `DELIVERED → RETURNED`. Solo actúa sobre cambios futuros; las ventas históricas no se reescriben (sección 13).

## 4. Dinero, ficha comercial y cálculo

- Pesos COP enteros en `BIGINT`; en JSON, cadenas decimales (`"200"`). `currency` siempre `COP`.
- La ficha comercial (`item_commercial_terms`) aporta precio de venta, costo de referencia opcional y versión. Sin ficha, el borrador responde `PRICE_REQUIRED`.
- El descuento unitario cumple `0 <= descuento <= precio` (`INVALID_DISCOUNT`). Un neto cero es válido y no implica cobro.
- V-1: en un producto, toda rebaja (`unitDiscount > 0`) lleva su motivo, copiado en la línea; un precio final por encima del de lista se rechaza. Detalle en la [sección 15](#15-precio-rebajado-con-motivo-v-1).

Por línea y por venta:

```text
lineTotal     = (unitPrice − unitDiscount) × quantity
subtotal      = Σ unitPrice × quantity
discountTotal = Σ unitDiscount × quantity
total         = subtotal − discountTotal
```

Confirmar compara la versión de la ficha guardada en cada línea (`commercialTermsVersion`) con la vigente y, desde C-3, el precio guardado (`listPrice` en un servicio, `unitPrice` en un producto) con el precio vigente del día; si algo cambió, `PRICE_CHANGED`. Así se detecta una oferta que empieza o vence sin cambiar la versión (sección 16). Desde F2c-2, un cambio **solo de costo** hecho por una compra o por «Editar costo» no invalida el borrador (sección 18). No compara nombre ni SKU. Tras confirmar solo cuentan las instantáneas de la línea (`itemName`, `sku`, `unitPrice`, `unitCost`, `unitDiscount`, `lineTotal`). Una devolución no recalcula importes de la venta.

### Restricciones en base de datos

| Migración | Tabla | Regla |
| --- | --- | --- |
| `20261124100000_sale_integrity_checks` | `"Sale"` | `currency = 'COP'`; `subtotal`, `discountTotal`, `total >= 0`; `discountTotal <= subtotal`; `subtotal − discountTotal = total` |
| | `"SaleLine"` | `quantity > 0`; `unitPrice`, `unitDiscount`, `lineTotal >= 0`; `unitCost` nulo o `>= 0`; `unitDiscount <= unitPrice`; `lineTotal = (unitPrice − unitDiscount) × quantity` |
| | `"SaleReturnLine"` | `receivedQuantity > 0`; `resellableQuantity`, `damagedQuantity >= 0`; `resellableQuantity + damagedQuantity = receivedQuantity` |
| `20261124200000_inventory_movements_allow_sale_origin` | `inventory_movements` | `origin` en `MANUAL`, `INVENTORY_BATCH`, `SALE`; `SALE` exige referencias de venta y actor, sin lote; los demás orígenes no admiten referencias de venta |
| `20261124210000_sale_partial_returns_and_movement_roles` | `inventory_movements` | `inventory_movements_sale_role_type_check`: `SALE_CONFIRMATION` = `OUT`; `SALE_CANCELLATION` y `SALE_RETURN_RESELLABLE` = `IN`; `SALE_RETURN_DAMAGED` no se admite |
| | `"SaleReturnLine"` | Trigger `sale_return_line_guard`: bloquea la línea vendida `FOR UPDATE` y rechaza que la suma devuelta supere lo vendido (`SALE_RETURN_EXCEEDS_SOLD`) o que la línea pertenezca a otra venta (`SALE_RETURN_LINE_SALE_MISMATCH`). Índice `SaleReturnLine_saleLineId_idx`. |
| | `"Sale"` | Trigger `sale_status_transition_guard` (sección 3) |

Siguen dependiendo del servicio: que `subtotal`/`discountTotal` coincidan con la suma de líneas y la inmutabilidad de líneas confirmadas. Antes de aplicar una migración, comprobar los datos con [la consulta de solo lectura](sql/verify-sale-integrity.sql), que también informa de las reglas entre tablas como diagnóstico.

## 5. Modelo de datos

| Tabla | Campos relevantes |
| --- | --- |
| `"Sale"` | `id`, `userId`, `status`, `version`, `currency`, `subtotal`, `discountTotal`, `total`, fechas `confirmedAt`/`deliveredAt`/`cancelledAt`/`returnedAt`. Cliente: `customerId?` (cliente del mismo propietario) e instantáneas `customerNameSnapshot`, `customerPhoneSnapshot`, `customerEmailSnapshot`; además `customerName`/`customerPhone` heredados. `sourceOrderId?` único: como máximo una venta por pedido. `returnedAt` solo se fija cuando la venta queda devuelta por completo. |
| `"SaleLine"` | `saleId`, `inventoryItemId`, `quantity`, instantáneas de nombre, SKU, precio, costo, descuento y total, `commercialTermsVersion`; desde I-7, `listPrice` (solo servicios) y desde V-1, `discountReason` y `discountReasonCode` (motivo de la rebaja). Una línea por artículo (`UNIQUE (saleId, inventoryItemId)`). No tiene `userId`; la propiedad se hereda de la venta. |
| `"SaleOperation"` | `id` (= `operationId`), `requestId`, `saleId`, `userId`, `type` (texto: `CREATE`, `UPDATE_DRAFT`, `CONFIRM`, `DELIVER`, `CANCEL`, `RETURN`, `ORDER_CONVERSION`), `status`, `expectedSaleVersion`, `requestHash`, `responseSnapshot`, `completedAt`. `UNIQUE (userId, requestId)`. |
| `"SaleReturn"` | `saleId`, `userId`, `operationId` único, `reason`, `createdAt`. **Una por cada devolución**: una venta puede tener varias. |
| `"SaleReturnLine"` | `returnId`, `saleLineId`, `receivedQuantity`, `resellableQuantity`, `damagedQuantity`. Una fila por línea dentro de cada devolución (`UNIQUE (returnId, saleLineId)`); la misma línea vendida puede aparecer en varias devoluciones. |
| `inventory_movements` | Los movimientos de venta usan `origin = 'SALE'`, `saleId`, `saleLineId`, `saleMovementRole`, `key = operationId` y `actorUserId`. `SALE_RETURN_DAMAGED` existe en el enum pero no se escribe y el CHECK lo rechaza: lo dañado no genera movimiento. |

Ninguna restricción de unicidad limitaba las ventas a una sola devolución; lo impedía solo el servicio. La migración `20261124210000` no relaja ninguna unicidad: añade el índice por `saleLineId` y el trigger acumulativo. Todas las FKs de venta usan `RESTRICT`. No hay endpoint ni columna para borrar o archivar ventas.

## 6. API

Rutas privadas bajo `/api`, con cookie HttpOnly y proxy same-origin, `Cache-Control: private, no-store` y cuerpos JSON de hasta 32 KiB. Respuesta correcta: `{ "result": ... }` con importes como cadenas.

| Método y ruta | Cuerpo | Resultado |
| --- | --- | --- |
| `GET /sales` | — | Las **50** ventas más recientes (`createdAt`, `id` descendente), con líneas y cliente. Sin filtros ni paginación. |
| `GET /sales/:id` | — | Venta con líneas y cliente. |
| `POST /sales` | `operationId`, `requestId`, `customerId?` o `customerName?`/`customerPhone?` | Borrador vacío (versión 1). |
| `PATCH /sales/:id` | `operationId`, `expectedVersion`, `lines[1..100]` (`inventoryItemId`, `quantity`, y `unitDiscount` o `finalUnitPrice` con `discountReason` y `discountReasonCode?`; `unitPrice?` en servicios), cliente opcional | Borrador recalculado, con `warnings` (V-1, `BELOW_COST`). |
| `POST /sales/:id/confirm` | `operationId`, `requestId`, `expectedVersion`, `deliverImmediately` (por defecto `false`) | Venta confirmada o entregada, **con `lines` y `returns`**. |
| `POST /sales/:id/deliver` | `operationId`, `requestId`, `expectedVersion` | Venta entregada, con `lines` y `returns`. |
| `POST /sales/:id/cancel` | `operationId`, `requestId`, `expectedVersion`, `reason` | Venta cancelada, con `lines` y `returns`. |
| `POST /sales/:id/returns` | `operationId`, `requestId`, `expectedVersion`, `reason`, `lines[1..100]` (`saleLineId`, `receivedQuantity`, `resellableQuantity`, `damagedQuantity`) | Venta `DELIVERED` o `RETURNED`, con `lines` y todas sus `returns` (cada una con sus líneas, en orden de creación). |
| `POST /orders/:orderId/convert-to-sale` | Ver [sección 9](#9-conversión-de-pedidos) | `{ success, sale, idempotent }`; `sale` con `lines` y `returns`. |

Errores:
- `400`: `INVALID_SALE_INPUT` (Zod), `ITEM_NOT_FOUND`, `PRICE_REQUIRED`, `INVALID_DISCOUNT`, `PRICE_NOT_EDITABLE` y `SERVICE_PRICE_OUT_OF_RANGE` (I-7), `DISCOUNT_REASON_REQUIRED`, `PRICE_ABOVE_LIST` y `DISCOUNT_NOT_FOR_SERVICE` (V-1, con mensaje en español), `RETURN_LINE_DUPLICATE` (la misma línea dos veces en una devolución) y `RETURN_LINE_NOT_FOUND` (línea que no es de la venta).
- `401`: sin sesión, o `AUTH_REQUIRED` con la cuenta cerrada.
- `404`: `NOT_FOUND` (venta ausente o ajena) y `CUSTOMER_NOT_FOUND`.
- `409`: `VERSION_CONFLICT`, `INVALID_TRANSITION`, `STOCK_INSUFFICIENT`, `PRICE_CHANGED`, `IDEMPOTENCY_CONFLICT`, `RETURN_EXCEEDS_SOLD` y `CUSTOMER_ARCHIVED`; en la conversión, además, `ORDER_ALREADY_CONVERTED`.
- `500 SALE_OPERATION_FAILED` para cualquier otro fallo.

En la mayoría de los `409` el mensaje es el propio código.

La interfaz (`/dashboard/ventas`, enlazada en la cabecera del panel) cubre el ciclo completo: listado con filtro por estado (incluida «Devuelta parcialmente», derivada de `returns`); detalle con líneas, totales del servidor, fechas e historial de devoluciones; editor de borrador con buscador de inventario y cliente; y confirmar, confirmar y entregar, entregar, cancelar y devoluciones parciales con un máximo de lo pendiente por línea. Las acciones importantes piden confirmación con el AlertDialog de Radix. Cada intención del usuario usa una `operationId`, que se conserva en doble clic y en «Reintentar», con una `requestId` nueva en cada envío. `GET /sales` y `GET /sales/:id` incluyen `returns` desde F0d-2.

## 7. Idempotencia: una clave por llamada

No hay preparación en dos pasos ni `GET /sale-operations`. Cada mutación lleva su propia identidad, generada por el cliente:

- `operationId`: UUID de la intención; se reutiliza al reintentar la misma acción. **El recibo se busca solo por `operationId`** del propietario.
- `requestId`: UUID de la transmisión. Se guarda en el recibo, pero **no forma parte del hash** ni identifica la operación. Un reintento puede usar una `requestId` nueva. En `PATCH /sales/:id` no se envía; el servidor usa `requestId = operationId`. Reutilizar una `requestId` en otra operación choca con `UNIQUE (userId, requestId)` y responde `409 IDEMPOTENCY_CONFLICT`, tanto en `/sales` como en la conversión.
- `requestHash`: SHA-256 de `JSON.stringify` del cuerpo validado **sin `requestId`** ([`sale-operation-hash.ts`](../catalog-api/src/services/sale-operation-hash.ts)). Para los recibos guardados antes de este cambio, cuyo hash incluía `requestId`, también se acepta un reintento exacto con la misma `requestId`.

| Situación | Resultado |
| --- | --- |
| Misma `operationId`, mismo contenido, cualquier `requestId` | Se devuelve el recibo guardado, sin repetir efectos. En `confirm`, `deliver`, `cancel` y `returns`, la comprobación se hace tras bloquear la venta y **antes** de comprobar estado o versión. |
| Misma `operationId`, otro contenido, otro tipo de operación u otra venta o pedido | `409 IDEMPOTENCY_CONFLICT` |
| `operationId` nueva sobre una versión superada | No es un reintento: `VERSION_CONFLICT` o `INVALID_TRANSITION`. |

En `confirm`, `deliver`, `cancel`, `returns` y la conversión el recibo es `responseSnapshot`. **Desde S-2** (10/12/2026) guarda solo `{ receiptFormat: 2, saleId, status, version, payments }` (`payments`: si la respuesta llevaba el bloque de pagos), sin datos del cliente, IMEI ni motivos; al repetir, la respuesta es la venta leída de nuevo con la misma forma, es decir, su estado **actual**. Los recibos anteriores a S-2 guardan el resultado completo de entonces y se siguen devolviendo tal cual; los anteriores a la versión 2.1 no incluyen líneas. `POST /sales`, `PATCH /sales/:id` y `convert-to-sale` devuelven la venta actual.

El registro de la operación se crea dentro de la misma transacción que sus efectos. Si la transacción falla, no queda operación y el mismo `operationId` puede reintentarse. Los estados `REJECTED` y `ABANDONED` existen en el enum pero no se usan. La interfaz reutiliza las claves al reintentar la creación de borradores; para las devoluciones genera claves nuevas en cada clic.

## 8. Transacciones y bloqueos

Orden de bloqueo para `confirm`, `deliver`, `cancel` y `returns` (desde F2a-2a es el orden único de dinero y existencias de [Agents.md](../Agents.md) y del [contrato de pagos, 15.A](sales-payments-cartera-contract.md#15-correcciones-del-planificador)):

1. Bloqueo por cuenta y `users` `FOR SHARE` con `lockAccountForMoney`: `pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(ownerId))` y después la fila del propietario, comprobando que la cuenta no esté cerrada.
2. Fila de `"Sale"` `FOR UPDATE`. Dos llamadas sobre la misma venta se serializan, incluidas dos devoluciones: la segunda ve el estado y la versión ya cambiados.
3. Recibo previo (sección 7).
4. Estado, versión y, en devoluciones, cantidades ya devueltas por línea.
5. Artículos implicados con `SELECT … FROM inventory_items … ORDER BY id FOR UPDATE`, y después lectura de su saldo. Es el mismo orden que usan los lotes de inventario.
6. Validación de todas las líneas antes de escribir; luego saldos, movimientos, estado y recibo en el mismo commit. En devoluciones, el trigger `sale_return_line_guard` vuelve a comprobar cada línea bajo bloqueo de la línea vendida.

**Conversión de pedidos:** bloqueo por cuenta → `users` `FOR SHARE` → pedido `FOR UPDATE` → (venta nueva) → artículos `ORDER BY id FOR UPDATE`, solo en `CONFIRMED`/`DELIVERED`. El saldo, la ficha comercial y el costo se leen después de bloquear. Un borrador no bloquea artículos.

Con dos confirmaciones o conversiones por la última unidad, una confirma y la otra recibe `STOCK_INSUFFICIENT` sin dejar escrituras. Cada movimiento parte del saldo dejado por el anterior. `inventory_items` conserva `CHECK (stock >= 0)` como defensa adicional.

Otros flujos: `POST /sales` usa un advisory lock por propietario (`sale-create-v1`) y `PATCH /sales/:id` bloquea la venta `FOR UPDATE`. Los borradores no toman el bloqueo por cuenta. Ninguna operación de ventas toma locks de catálogo. El cierre de cuenta toma primero el mismo bloqueo por cuenta y después `Order → Catalog → User FOR UPDATE`, así que la conversión y el cierre se serializan y ya no se traban (antes de F2a-2a, PostgreSQL abortaba una de las dos con `40P01`).

## 9. Conversión de pedidos

`POST /api/orders/:orderId/convert-to-sale` crea una venta a partir de un pedido del catálogo propio.

- Cuerpo: `operationId`, `requestId` (deben ser distintos), `customerId?`, `mode` (`DRAFT` por defecto, `CONFIRMED` o `DELIVERED`) y `acceptPriceDifference` (por defecto `false`).
- El pedido debe ser del propietario (`ORDER_NOT_FOUND`), no haberse convertido ya (`409 ORDER_ALREADY_CONVERTED`) y estar `PENDING` o `CONFIRMED` (`ORDER_STATUS_NOT_CONVERTIBLE`). Cada línea necesita la variante guardada en el pedido (desde C-4) o, en pedidos anteriores, un producto vinculado a un artículo de inventario (`ORDER_ITEM_NOT_INVENTORY`) con ficha comercial (`PRICE_REQUIRED`).
- El precio de la venta es el **congelado en el pedido**, con descuento 0. Si difiere del precio vigente del día, oferta incluida (leído bajo bloqueo en `CONFIRMED`/`DELIVERED`), exige `acceptPriceDifference: true` (`PRICE_DIFFERENCE_REQUIRES_CONFIRMATION`). Desde C-5, ese 409 añade `lines[]` con `productName`, `quantity`, `orderPrice` y `currentPrice` de cada producto que cambió. La pantalla dice que se respeta el precio del pedido y muestra los dos.
- Las instantáneas del comprador salen del pedido. Un `customerId` explícito solo crea el vínculo operativo, nunca sustituye esas instantáneas. Un teléfono de más de 24 caracteres se rechaza sin recortarlo.
- `sourceOrderId` es único: un pedido produce como máximo una venta. Dos conversiones del mismo pedido con claves distintas se serializan por el bloqueo del pedido; la segunda recibe `ORDER_ALREADY_CONVERTED`. La conversión no modifica el pedido.
- En `CONFIRMED`/`DELIVERED` descuenta stock y registra `SALE_CONFIRMATION`, igual que `confirm`.

## 10. Devoluciones

- Solo para ventas `DELIVERED`. Se permiten **varias devoluciones** sobre la misma venta, cada una con cualquier subconjunto de líneas y cantidades. Cada devolución tiene su propio `operationId`, recibo, motivo, filas `"SaleReturnLine"` y movimientos.
- En cada línea enviada: `receivedQuantity > 0` y `resellableQuantity + damagedQuantity = receivedQuantity`. La línea debe ser de la venta (`RETURN_LINE_NOT_FOUND`) y no repetirse en la misma devolución (`RETURN_LINE_DUPLICATE`). Lo devuelto en total para esa línea no puede superar lo vendido (`RETURN_EXCEEDS_SOLD`): lo valida el servicio bajo el bloqueo de la venta y lo repite el trigger de la base de datos.
- Solo lo revendible vuelve al stock (`SALE_RETURN_RESELLABLE`); lo dañado queda registrado sin movimiento.
- La venta sigue `DELIVERED` mientras quede algo sin devolver y pasa a `RETURNED`, con `returnedAt`, en la devolución que completa todas las líneas. Después no admite más devoluciones.
- No se recalculan importes ni se registra reembolso.

## 11. Pruebas

- [`sale-integrity.test.ts`](../catalog-api/src/services/sale-integrity.test.ts): doble con bloqueos de fila, deshacer por transacción y réplica del trigger de devoluciones. Cubre:
  - carreras de confirmación, orden de bloqueo, y cancelación y devolución concurrentes;
  - reintentos, incluso con `requestId` nueva, y conflictos por contenido;
  - rechazo de cancelar una venta entregada;
  - devoluciones parciales hasta `RETURNED`, devolución de más, línea duplicada o ajena, y dos devoluciones concurrentes;
  - líneas en las respuestas.
- [`sale-conversion.test.ts`](../catalog-api/src/services/sale-conversion.test.ts): conversión, instantáneas, orden de bloqueo pedido → artículos con lectura del stock tras bloquear, reintento con `requestId` nueva y `ORDER_ALREADY_CONVERTED`.
- `sale-customer.test.ts` y `customer-sales.test.ts`: clientes e instantáneas.
- [`verify-sale-integrity-postgres.ts`](../catalog-api/src/scripts/verify-sale-integrity-postgres.ts): ensayo en PostgreSQL local (`catalogo_test`, esquema aleatorio) con la cadena real de migraciones y sin cambios manuales en el esquema. 24 etapas el 24/11/2026:
  - migraciones por etapas, incluida una venta legada entregada y cancelada antes de las reglas nuevas;
  - reglas en base de datos: rol frente a tipo, transiciones y devolución de más;
  - flujo completo con devolución parcial en dos pasos hasta `RETURNED`;
  - cancelar una entregada, devoluciones y conversiones concurrentes;
  - reintentos con `requestId` nueva;
  - conciliación del registro y consulta final.

  Ejecutar desde `catalog-api` tras `npm.cmd run build`: `'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:sales-postgres`.

## 12. Diferencias con la versión 1.1

| Versión 1.1 (diseño) | Código vigente |
| --- | --- |
| Preparar la operación (`POST /sales/:id/operations`) y ejecutarla; `GET /sale-operations/:id` y `abandon`. | Una clave por llamada (`operationId`, más `requestId` de transmisión); sin preparación ni consulta de operaciones. |
| Sin FK de pedido en el MVP. | `sourceOrderId` único y `convert-to-sale`. |
| `nonResellableQuantity`. | `damagedQuantity`. |
| Devolución total única por venta. | Devoluciones parciales y acumulativas. |
| Listado con filtros, cursor y 24 resultados. | Máximo 50, sin filtros ni paginación. |
| `DRAFT → CANCELLED` permitido. | Un borrador no se cancela. |
| Confirmar exige revisar cambios de nombre o SKU. | Solo compara la versión de la ficha comercial. |
| `SaleLine.userId`, `taxMode = NOT_MANAGED`, origen de movimiento por rol (`SALE_CONFIRMATION`…). | Sin `userId` en la línea ni `taxMode`; `origin = 'SALE'` más `saleMovementRole`. |
| Rechazos de negocio persistidos como `REJECTED`. | No se persisten; la transacción se revierte. |
| `503 RETRY_SAME_OPERATION`. | `500 SALE_OPERATION_FAILED`. |
| Bloqueo del cierre de cuenta con ventas `CONFIRMED` pendientes. | No implementado. |

## 13. Limitaciones y riesgos conocidos

- **Venta de prueba entregada y después cancelada (`29b2435…`).** Existe en producción por la regla anterior. No se corrige: la consulta previa la muestra como `DIAGNÓSTICO` (`Sale_cancelled_after_delivery`) y los triggers nuevos no la tocan porque solo actúan sobre cambios futuros. Su cancelación reingresó todo el stock sin recepción física.
- **Interfaz:** la conversión de pedidos sigue en el panel de pedidos del catálogo. El panel de Ventas no muestra el recibo original de una operación repetida, sino la venta actual tras recargar.
- **Cierre de cuenta frente a conversión:** resuelto en F2a-2a con el bloqueo único por cuenta (sección 8). Antes, el orden de bloqueo era inverso y PostgreSQL abortaba una de las dos transacciones (500, reintentable).
- **Recibos anteriores a la v2.1:** no incluyen líneas, y su hash incluía `requestId`. Un reintento de una operación antigua con una `requestId` distinta responde `IDEMPOTENCY_CONFLICT`.
- **Sin respaldo en base de datos:** las sumas de líneas frente a totales de la venta y la inmutabilidad de líneas confirmadas.

## 14. Cambios de la versión 2.1

Corrigen lo encontrado en la prueba en producción del 24/11/2026. Migración `20261124210000_sale_partial_returns_and_movement_roles`.

| Versión 2.0 | Versión 2.1 |
| --- | --- |
| Se podía cancelar una venta `DELIVERED`. | Solo `CONFIRMED`; `DELIVERED` responde `409 INVALID_TRANSITION` y la base de datos rechaza la transición. |
| El hash incluía `requestId`; el recibo se buscaba por `operationId` o `requestId`. | El hash excluye `requestId` y el recibo se busca solo por `operationId`. Una `requestId` nueva con el mismo contenido recupera el resultado. |
| Una sola devolución total por venta (`RETURN_MUST_BE_TOTAL`). | Varias devoluciones parciales; `RETURN_EXCEEDS_SOLD`, `RETURN_LINE_DUPLICATE` y `RETURN_LINE_NOT_FOUND`; trigger acumulativo. |
| La conversión descontaba stock sin bloquear artículos; una segunda clave del mismo pedido daba 500. | Bloquea artículos por id y lee el saldo tras bloquear; `409 ORDER_ALREADY_CONVERTED`. |
| Sin regla de rol frente a tipo de movimiento. | `inventory_movements_sale_role_type_check`. |
| Las respuestas de confirmar, entregar, cancelar y devolver no incluían líneas. | Incluyen `lines` y `returns`. |

## 15. Precio rebajado con motivo (V-1)

Rama `v-1`, migración `20261206100000_sale_line_discount_reason` ([runbook](despliegue-v-1.md)). Al vender, el precio de un producto se puede bajar escribiendo su precio final; la rebaja y su motivo quedan copiados en la línea.

### 15.1 Entrada de una línea (`PATCH /sales/:id`)

| Campo | Regla |
| --- | --- |
| `unitDiscount` | Como antes: el descuento por unidad, entero como cadena. Ahora es opcional: cada línea envía **`unitDiscount` o `finalUnitPrice`, uno de los dos** (`INVALID_SALE_INPUT` si llegan los dos o ninguno). Los cuerpos anteriores (siempre con `unitDiscount`) se validan y se resumen igual: su `requestHash` no cambia. |
| `finalUnitPrice` | Solo en productos. El precio por unidad tras la rebaja; el servidor guarda `unitDiscount = precio de lista − finalUnitPrice` (el precio de lista de la línea es el **precio vigente**, oferta incluida: sección 16). Mayor que el de lista: `PRICE_ABOVE_LIST`. Igual al de lista: no hay rebaja. Cero es válido (neto cero). |
| `discountReason` | Texto de 3 a 200 caracteres (se recortan los espacios de los extremos). **Obligatorio en toda rebaja de un producto**, venga de `finalUnitPrice` o de `unitDiscount` (`DISCOUNT_REASON_REQUIRED`). Sin rebaja, se descarta: la línea queda sin motivo. |
| `discountReasonCode` | Opcional: `NEGOTIATION` («Negociación con el cliente»), `FREQUENT_CUSTOMER` («Cliente frecuente»), `PRODUCT_DETAIL` («Producto con detalle») u `OTHER`. Un código rápido sin texto guarda su etiqueta; `OTHER` exige el texto. |

Las **líneas de servicio siguen como en I-7**: su precio se cambia con `unitPrice` y no llevan motivo; `finalUnitPrice`, `discountReason` o `discountReasonCode` en un servicio responden `DISCOUNT_NOT_FOR_SERVICE`. Los pedidos convertidos siguen con descuento 0. **F4-7:** el panel ya no agrega líneas de servicio (Vender cobra el «Servicio rápido» con `POST /service-orders/quick-sale`, [contrato de Servicio técnico, 23](service-contract.md#23-f4-7-servicio-rápido-en-vender-y-cierre-de-f4)); la API las sigue aceptando para un panel anterior y para leer las ventas antiguas.

### 15.2 Lo que guarda la línea y lo que responde

- La línea conserva como copia el precio de lista (`unitPrice`), la rebaja (`unitDiscount`), el motivo (`discountReason`) y el código (`discountReasonCode`). El precio final es `unitPrice − unitDiscount`; `lineTotal` y los totales de la venta se calculan como en la sección 4.
- **Aviso de costo:** si el precio final de un producto queda por debajo de su costo de referencia copiado (`unitCost`), la línea se acepta y la respuesta trae `warnings: [{ code: "BELOW_COST", saleLineId, inventoryItemId, unitCost, finalUnitPrice }]` (importes como cadenas). `PATCH /sales/:id`, su reintento y `GET /sales/:id` lo calculan desde las líneas guardadas; `GET /sales` no lo trae. Un producto sin costo o un servicio nunca lo da.
- Confirmar, entregar, cancelar y devolver no cambian: la rebaja de una venta confirmada no se edita (fuera de alcance). Confirmar no vuelve a exigir el motivo: un borrador guardado antes de V-1 con descuento y sin motivo se confirma como antes; si se edita, el servidor lo pide.
- El reintento con la misma `operationId` y el mismo cuerpo devuelve el borrador sin escribir nada; con otro motivo, `IDEMPOTENCY_CONFLICT`.

### 15.3 Base de datos

| Regla | Detalle |
| --- | --- |
| `SaleLine_discount_reason_check` | `discountReason` nulo, o de 3 a 200 caracteres sin los espacios de los extremos, con `unitDiscount > 0` y en una línea sin `listPrice` (nunca un servicio). |
| `SaleLine_discount_reason_code_check` | `discountReasonCode` nulo, o uno de los cuatro códigos y con `discountReason`. |

**Ninguna regla de la base exige el motivo**: la API publicada antes de V-1 guarda descuentos sin él y debe seguir funcionando mientras se reemplaza; las líneas anteriores quedan sin motivo. La obligación es del servidor nuevo.

### 15.4 Interfaz

Vender: el precio de cada producto se toca y abre «Precio final (c/u)» con el de lista como referencia; debajo de la línea, «$ 65.000 → $ 60.000 · rebaja $ 5.000» y «Motivo: …». El motivo es obligatorio (chips «Negociación con el cliente», «Cliente frecuente», «Producto con detalle» y «Otro», que abre un texto). Bajo el costo, el aviso naranja «Por debajo del costo ($ X)», que no bloquea. Sustituye al desplegable «Descuento por unidad». Nada llega al borrador hasta «Aplicar», así que el autoguardado nunca envía una rebaja sin motivo. Detalle de la venta: la rebaja y su motivo por línea («Sin motivo registrado» en las anteriores a V-1). Historial: «Con rebaja» en la venta. Ver el [README de diseño](diseno/README.md#precio-rebajado-con-motivo-v-1).

### 15.5 Fuera de alcance

Rebaja al total de la venta; cambiar la rebaja de una venta confirmada o entregada; ofertas (sección 16); reportes de rebajas; límites configurables.

### 15.6 Pruebas

- `npm.cmd run test:price-cut-postgres` (PostgreSQL local, guarda primero): migración con la consulta previa antes y después y sin deriva; el `INSERT` y el descuento sin motivo de la API publicada; precio final convertido en rebaja; motivo obligatorio; precio sobre la lista; aviso de costo; servicios; reglas de la base; reintento idempotente; mensajes HTTP; aislamiento entre cuentas.
- API: `src/services/sale-customer.test.ts` (reglas con un doble de Prisma). Frontend: `scripts/verify-price-cut-ui.mjs` (en `npm test`) y `npm.cmd run test:price-cut-browser`.

## 16. Precio vigente y ofertas (Catálogo C-3)

En `main` (`9879561`), sin migración. El precio sale de una sola función, `precioVigente` ([contrato del Catálogo, 4.3](catalog-contract.md)).

- **Borrador (`PATCH /sales/:id`):** el precio de lista de la línea es el precio vigente del día de Bogotá. La rebaja se mide contra él: un precio final por debajo del de lista pero por encima de la oferta responde `PRICE_ABOVE_LIST`. El motivo sigue siendo obligatorio. La línea guarda `offerApplied`. El costo no cambia.
- **Confirmar:** si el precio guardado ya no es el vigente, 409 `PRICE_CHANGED` con un mensaje en español y sin mover nada. Volver a guardar las mismas líneas escribe el precio de hoy.
- **Borrador de un pedido convertido:** conserva el precio del pedido, que ya se aceptó al convertir. Mientras nadie lo edite, confirmar solo compara la versión de la ficha. Al editarlo toma el precio vigente, como antes; lo cambia V-2 (sección 17).
- **Servicios:** su precio de lista copiado (`listPrice`) también es el vigente. El precio cobrado sigue siendo libre.
- **Vender:** tras `PRICE_CHANGED`, «Actualizar precios» vuelve a guardar el ticket y muestra el precio nuevo. Antes, «Entendido» solo cerraba el aviso y el cobro fallaba de nuevo hasta cambiar una línea.
- **Vender con ofertas (C-5):** las tarjetas, las variantes y la línea del ticket muestran el precio vigente, la etiqueta «Oferta» y el precio de lista tachado, también en un borrador restaurado y en un servicio. Antes, las tarjetas mostraban el precio de lista. La rebaja de V-1 se sigue midiendo contra el precio vigente, y el editor lo llama «Precio de oferta». El precio de lista es solo para mostrar: no se envía ni se guarda en la línea.

Pruebas: `npm.cmd run test:store-offers-browser` (C-5), `npm.cmd run test:offers-postgres`, `src/services/current-price.test.ts`, `sale-integrity.test.ts`, `sale-customer.test.ts`, `sale-conversion.test.ts` y `npm.cmd run test:price-cut-browser`.

## 17. Borrador de un pedido editado en Vender (V-2, pendiente)

Decisión del dueño (08/12/2026), sin implementar. Al editar en Vender un borrador creado desde un pedido:

- Las líneas que vienen del pedido conservan el precio del pedido.
- Las líneas nuevas usan el precio vigente.

Hasta V-2, editar el borrador pone el precio vigente en todas las líneas, y la pantalla de Pedidos lo avisa al convertir.

## 18. Un cambio solo de costo no invalida el borrador (F2c-2)

Decisión del dueño del 22/12/2026, implementada en la rama `f2c-2` sin migración.

**Regla:** si lo único que cambia en la ficha comercial de una variante es el costo de referencia, las ventas en borrador que ya la tienen siguen siendo válidas. Al confirmar, la línea toma el costo vigente en ese momento. Un cambio de precio sigue respondiendo `PRICE_CHANGED` («El precio cambió»), como siempre.

**Qué cuenta como «solo costo»:** la ficha queda con la misma moneda, el mismo precio de venta y la misma oferta (precio y fechas). Lo comprueba `onlyCostChanged` en [draft-cost.ts](../catalog-api/src/services/draft-cost.ts). Si cambian a la vez el precio y el costo, es un cambio de precio.

**Qué escrituras aplican la regla:**
- Registrar una compra (`POST /api/purchases`), que promedia el costo ([contrato de Compras](purchases-contract.md)).
- «Editar costo» en bloque (`POST /api/inventory/prices` con `cost` y sin `change`).
- La ficha de la variante (`PATCH /api/inventory/variants/:id` con `terms`) cuando solo cambia el costo.
- Desde F2c-2b (23/12/2026): la importación de Excel si no cambia el precio, la entrada a mano con costo y la entrada de repuestos ([contrato de Compras, 20](purchases-contract.md#20-f2c-2b-toda-entrada-con-costo-promedia)).

Las rutas anteriores de Inventario siguen invalidando el borrador como antes, porque suben la versión de la ficha sin esta corrección.

**Cómo funciona, sin migración:** el trigger `inventory_terms_version` sigue subiendo la versión de la ficha con cualquier cambio, también el de costo. La escritura que cambia solo el costo hace esto en su misma transacción:
1. Bloquea con `FOR UPDATE` las ventas `DRAFT` de la cuenta que tienen esa variante, por `id`, **antes** de las variantes (orden de `Agents.md`: venta antes que artículos de inventario).
2. Escribe la ficha. La versión sube.
3. En esas ventas, las líneas de la variante que tenían la versión anterior pasan a la versión nueva y al costo nuevo (`keepDraftsOnCostChange`).

Una línea que ya estaba desactualizada (con una versión más vieja) no se toca: sigue respondiendo `PRICE_CHANGED`. Confirmar no cambia: sigue comparando la versión y el precio, y copia el costo de la línea.

**Límite conocido:** si un borrador se guarda justo mientras la compra está en curso y no tenía antes esa variante, puede quedar con la versión anterior y responder `PRICE_CHANGED` al confirmar. Es el comportamiento de antes, así que no hay riesgo de vender con un precio equivocado; basta con «Actualizar precios».

**Pruebas:** `test:purchases-postgres` (un borrador se confirma tras una compra, tras «Editar costo» y tras la ficha con el mismo precio; un cambio de precio, o de precio y costo, sigue con `PRICE_CHANGED`) y `test:account-lock-postgres` (una venta en borrador se confirma mientras dos compras la tocan, sin `PRICE_CHANGED` ni bloqueos mutuos).

## 19. El costo propio de cada equipo (F2c-7)

**Decisión del dueño (3A).** Al confirmar una venta, la línea de un producto con IMEI toma como `unitCost` el costo propio de los equipos elegidos, no el promedio de la variante. Lo calcula `unitLineCost` y lo escribe `sellLineUnits` ([sale-units.ts](../catalog-api/src/services/sale-units.ts)), en la misma transacción.

- **Un equipo:** su costo de compra, con el flete que le tocó.
- **Varios en la misma línea:** el promedio de sus costos, redondeado al peso.
- **Si alguno no tiene costo propio:** la línea conserva el costo de referencia de la variante.
- **Por cantidad y servicios:** sin cambios.
- En el borrador se ve el costo de la variante, porque aún no se eligió el equipo. `BELOW_COST` se sigue midiendo contra ese costo.
- Las ventas ya confirmadas no se recalculan.

**Ejemplo:** la variante promedia $ 400.000 y se vende por $ 700.000 un equipo comprado a $ 300.000. La línea guarda $ 300.000 y la utilidad es $ 400.000 (antes, $ 300.000). Prueba: `test:supplier-returns-postgres`.
