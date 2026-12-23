# Contrato de Pagos de la venta (F2a) y Cartera por cobrar (F2)

**Estado:** aprobado por el dueño el 26/11/2026. F2a-1 (esquema), F2a-2a (bloqueo único) y F2a-2b (API de pagos, [sección 17](#17-api-f2a-2b-implementada)) están implementados; las reglas de F2a-3c (pagos obligatorios, conversión sin entrega y «anular y reemplazar») están en la [sección 18](#18-reglas-de-f2a-3c-decisiones-del-27112026). El esquema de cartera F2-1 está implementado, ensayado en local y aplicado en producción el 30/11/2026 ([sección 19](#19-esquema-f2-1-implementado)). La API de cartera F2-2 está publicada en `main` (`058933b`, [sección 20](#20-api-de-cartera-f2-2-implementada)), sin migración, con dos decisiones del dueño del 01/12/2026 que cambian la decisión 5 y la forma de pedir el fiado. Incluye sus decisiones ([sección 14](#14-decisiones-del-dueño)) y las correcciones del planificador A a E ([sección 15](#15-correcciones-del-planificador)), que prevalecen sobre cualquier texto anterior. El esquema de F2a-1 está implementado y ensayado en local, **sin aplicar en producción** ([sección 16](#16-esquema-f2a-1-implementado)). Este documento no autoriza despliegues.

Se apoya en el código desplegado de Ventas ([contrato v2.1](sales-contract.md)), Clientes ([historial](customer-sales-history.md)), Inicio ([resumen](dashboard-summary.md)) y el cierre de cuenta (`catalog-api/src/services/account-closure.service.ts`). Sigue el formato de [Gastos F1b](expenses-f1b-contract.md). Si el código y este documento chocan, manda el código: los choques encontrados y cómo se resolvieron están en la [sección 13](#13-choques-con-el-código-y-cómo-se-resuelven).

## 1. Decisiones del dueño que guían el diseño

1. Una venta registra **cómo se pagó**: efectivo, Nequi, Daviplata, transferencia, tarjeta, otro o fiado. Admite varios medios (pago mixto).
2. La parte fiada se vuelve deuda en Cartera. **Fiar exige un cliente vinculado.** Si al entregar queda saldo y la venta no tiene cliente, se cobra todo o se vincula un cliente en ese momento.
3. **La deuda nace al entregar.** Antes, la parte sin pagar es «por cobrar del pedido». El plazo corre desde la entrega.
4. **Plazo por defecto del negocio: 30 días**, editable en cada venta. Define el vencimiento y el estado «vencido». El vencimiento de una venta entregada **se puede cambiar con motivo y registro**.
5. **Cupo de fiado opcional** por cliente. Superarlo avisa en Vender y el dueño decide. **Desde el 01/12/2026 (sección 20):** la API responde `409 CREDIT_LIMIT_EXCEEDED` con las cifras y solo continúa si la petición trae la confirmación explícita (`confirmCreditLimit: true`); no es un bloqueo definitivo.
6. **Anticipos:** se pueden registrar pagos en una venta `CONFIRMED` sin entregar.
7. **Abonos:** por defecto se aplican a la deuda más antigua del cliente; se puede elegir una venta. **Un abono no puede superar lo que se debe**; la app muestra la deuda y ofrece «Abonar el total».
8. Venta cancelada o devuelta con dinero recibido: **primero reduce la deuda de esa venta**; lo que sobre queda como **saldo a favor** del cliente. Ese saldo se usa como medio de pago en otra venta, se cruza a mano contra sus deudas o se devuelve con «Devolver dinero» (registrado, con medio de pago). Sin cliente, el sobrante se devuelve en el momento o queda «por devolver». **Nunca se borran pagos.**
9. Una devolución reduce la deuda por el **valor de venta de lo devuelto**, revendible o dañado.
10. **Deudas anteriores a la app:** «Deuda inicial» por cliente (monto, vencimiento y nota), cobrable con abonos como cualquier otra.
11. Cierre de cuenta con cartera abierta: muestra lo que le deben, los saldos a favor, el dinero por devolver y las ventas sin entregar, y deja cerrar si el dueño confirma.
12. Recordatorios por WhatsApp: fuera de alcance (F3). Este contrato deja los datos que F3 necesitará.

**Principios técnicos:** todo por dueño de la sesión; importes COP enteros (`BIGINT`, cadena en JSON) calculados en el servidor; historial inmutable (anular con motivo y movimiento compensatorio, nunca editar ni borrar); operaciones idempotentes con clave persistida y una sola transacción; las lecturas nunca escriben; zona `America/Bogota`; las devoluciones parciales siguen igual en stock.

## 2. Modelo: deuda derivada, no tabla propia

| | Tabla de deuda propia (`receivables`: una fila por venta fiada con `amountDue`, `balance`, `status`) | Deuda derivada (el documento es la venta o la deuda inicial; el saldo sale de un libro de movimientos) |
| --- | --- | --- |
| Lectura de «Te deben» | Suma directa de `balance` | Suma de movimientos agrupada por documento (CTE en SQL) |
| Coherencia | El `balance` guardado puede desviarse de pagos y devoluciones; hay que actualizarlo en cada pago, abono, anulación, cancelación y devolución | No hay saldo guardado que desviar: el saldo es una fórmula sobre filas inmutables |
| Inmutabilidad | La fila de deuda se **edita** en cada abono | Los libros son de **solo inserción** |
| Ventas `CONFIRMED` («por cobrar del pedido») | Habría que crear la fila al entregar y otra cifra aparte antes | La misma fórmula sirve antes y después de entregar |
| Cambios en Ventas | Otra entidad con su propia máquina de estados | Tres columnas nuevas en `"Sale"` |
| Rendimiento | Muy bueno | Bueno con índices por documento; si una cuenta crece mucho se puede añadir una vista materializada sin cambiar el contrato |

**Decisión: deuda derivada.** El documento de la deuda es la venta (o, desde F2-1, la deuda inicial) y su saldo se calcula a partir de un **libro de movimientos de dinero**, de solo inserción. Se guardan en la venta solo los datos que no se pueden derivar: si registra pagos, el plazo pactado y la fecha de vencimiento fijada al entregar.

## 3. Entidades

| Entidad | Tabla | Fase | Papel |
| --- | --- | --- | --- |
| Venta | `"Sale"` (existe) | F2a-1 | Gana `paymentMode`, `paymentTermDays` y `paymentDueDate`. Sigue sin reescribir importes. |
| Movimiento de dinero | `sale_payment_entries` (**nueva**) | F2a-1 | Libro de solo inserción de **un documento**: pagos, saldo a favor usado, excedentes, devoluciones directas y anulaciones. En F2-1 gana las partes de abonos y las deudas iniciales. |
| Saldo a favor | `customer_credit_entries` (**nueva**) | F2a-1 | Libro de solo inserción por cliente: entradas por excedentes, usos, devoluciones de dinero y anulaciones. |
| Recibos de idempotencia | `sale_money_operations` (**nueva**) | F2a-1 | Como `expense_operations`: `(ownerId, operationId)`. Para las operaciones que no son una sola `"SaleOperation"` (anticipos, anulaciones, devoluciones de dinero; abonos en F2). |
| Ajustes de cartera | `receivable_settings` (**nueva**) | F2a-1 | Plazo por defecto del negocio. |
| Abono | `customer_receipts` (**nueva**) | **F2-1** | Dinero recibido de un cliente para su deuda; se reparte en filas `RECEIPT_ALLOCATION`. |
| Deuda inicial | `customer_opening_debts` (**nueva**) | **F2-1** | Documento de deuda anterior a la app (decisión 10). |
| Cambio de vencimiento | `receivable_due_date_changes` (**nueva**) | **F2-1** | Registro de cada cambio de vencimiento con motivo (decisión 4). |
| Cupo | `customers."creditLimit"` (**columna nueva**) | **F2-1** | `BIGINT` nulo: sin cupo. |

### 3.1 Cambios en `"Sale"` (F2a-1)

| Campo | Regla |
| --- | --- |
| `paymentMode` | Enum `SalePaymentMode`: `TRACKED` (registra sus pagos) o `LEGACY` (sin pagos registrados). **Por defecto `LEGACY`**: lo son todas las ventas existentes y las que siga creando la API publicada antes de F2a-2. La API de F2a-2 cambia un borrador a `TRACKED` **al confirmarlo** (también en la conversión de pedidos en modo `CONFIRMED`/`DELIVERED`). Solo se admite `LEGACY → TRACKED` en un `DRAFT`; después es definitivo. |
| `paymentTermDays?` | Plazo en días, de 0 a 365. Se fija al confirmar (por defecto, el del negocio) y se puede cambiar mientras la venta esté `DRAFT` o `CONFIRMED`. Nulo en `LEGACY`. |
| `paymentDueDate?` | `DATE` de Bogotá. Se fija **al entregar**: fecha de Bogotá de `deliveredAt` + `paymentTermDays`. Se fija siempre en ventas `TRACKED` entregadas, aunque estén pagadas. Se puede cambiar en una venta `DELIVERED` (decisión 4, con registro desde F2-1) y nunca vuelve a nulo. Nulo en `LEGACY`. |

Además: `UNIQUE ("id", "userId")` para las FKs compuestas. El cliente de una venta `TRACKED` queda fijo una vez entregada (corrección B). El trigger `sale_status_transition_guard` no cambia.

### 3.2 Movimiento de dinero (`sale_payment_entries`, F2a-1)

| Campo | Regla |
| --- | --- |
| `id`, `ownerId`, `saleId` | FK compuesta `(saleId, ownerId)` → `"Sale"("id", "userId")`. En F2-1, `saleId` pasa a ser nulo y se añade `openingDebtId`, con CHECK de exactamente un documento. |
| `kind` | Enum `SalePaymentEntryKind` (tabla abajo). `RECEIPT_ALLOCATION` se añade en F2-1. |
| `amount` | `BIGINT` de 1 a 1e12. El signo lo da `kind`. |
| `method?`, `methodNote?`, `reference?` | Enum `SalePaymentMethod`: `CASH`, `NEQUI`, `DAVIPLATA`, `BANK_TRANSFER`, `CARD`, `OTHER`. `OTHER` exige nota de 3 a 80 caracteres; los demás la exigen nula. `reference` de 1 a 100 caracteres. **Fiado no es un medio**: es el saldo que queda sin pagar. |
| `cashReceived?` | Solo en `PAYMENT` con `CASH`: efectivo entregado por el cliente, `>= amount`. Informativo ([sección 6](#6-efectivo-recibido-y-cambio)). |
| `creditEntryId?` | En `CREDIT_USE`, `EXCESS_TO_CREDIT` y sus anulaciones: el movimiento de saldo a favor emparejado. FK compuesta y **único**: cada movimiento de saldo se empareja con una sola entrada. |
| `reversesEntryId?` | En `REVERSAL`: la entrada anulada, de la misma venta (FK `(reversesEntryId, saleId)`). **Único**: se anula una sola vez. |
| `reason?` | Obligatorio en `REVERSAL` (3 a 300 caracteres); opcional en `SALE_REFUND`; prohibido en el resto. |
| `operationId`, `position` | La operación que la creó (recibo de venta o de cartera) y su número dentro de ella. `UNIQUE (ownerId, operationId, saleId, position)`: repetir una operación nunca duplica movimientos. |
| `createdAt` | Instante del servidor. |

| `kind` | Efecto sobre lo pagado de la venta | Cuándo nace |
| --- | --- | --- |
| `PAYMENT` | + | Al confirmar, como anticipo en `CONFIRMED` o al entregar, con un medio real. |
| `CREDIT_USE` | + | Saldo a favor del cliente usado como medio de pago o cruzado a mano contra la deuda (decisión 8). |
| `RECEIPT_ALLOCATION` (F2-1) | + | Parte de un abono aplicada a este documento. |
| `EXCESS_TO_CREDIT` | − | El dinero que sobra al cancelar, devolver o anular pasa al saldo a favor del cliente. |
| `SALE_REFUND` | − | Dinero devuelto directamente desde una venta **sin cliente** («Devolver ahora» o después). |
| `REVERSAL` | El contrario de la entrada anulada | Anular un pago, un uso de saldo, una parte de abono, un excedente o una devolución directa. |

### 3.3 Saldo a favor (`customer_credit_entries`, F2a-1)

| Campo | Regla |
| --- | --- |
| `id`, `ownerId`, `customerId` | FK compuesta `(customerId, ownerId)` → `customers`. |
| `kind` | `FROM_SALE` (+, excedente de una venta), `USED` (−, usado en una venta), `REFUND` (−, «Devolver dinero»), `REVERSAL` (contrario de la anulada). |
| `amount` | `BIGINT` de 1 a 1e12. |
| `saleId?` | Obligatorio en `FROM_SALE` y `USED`; en `REVERSAL`, el mismo que la entrada anulada; nulo en `REFUND`. FK compuesta. |
| `method?`, `methodNote?`, `reference?` | Solo en `REFUND`: con qué medio se devolvió. |
| `reversesEntryId?`, `reason?` | Como en el libro de la venta (FK `(reversesEntryId, customerId)`). |
| `operationId`, `position`, `createdAt` | `UNIQUE (ownerId, operationId, position)`. |

Saldo del cliente = Σ con signo; nunca negativo. Toda entrada con venta (`FROM_SALE`, `USED` y sus anulaciones) está emparejada con una entrada del libro de esa venta.

### 3.4 Abono (`customer_receipts`, F2-1)

`id`, `ownerId`, `customerId`, `amount`, `method`, `methodNote?`, `reference?`, `cashReceived?`, `receivedOn` (fecha de Bogotá, hoy por defecto, nunca futura), `targetDocument?` (venta o deuda inicial elegida; nulo = la más antigua), `operationId`, `createdAt`. **Solo inserción**: anular un abono es una `REVERSAL` de cada una de sus partes, con motivo, y el estado «anulado» se deriva de ellas. Invariante: `amount` = Σ de sus partes.

### 3.5 Deuda inicial (`customer_opening_debts`, F2-1)

Decisión 10. Es un **documento de deuda** como una venta entregada, sin líneas ni stock:

| Campo | Regla |
| --- | --- |
| `id`, `ownerId`, `customerId` | FK compuesta. |
| `amount` | `BIGINT` de 1 a 1e12. No se edita. |
| `dueDate` | `DATE` de Bogotá. Se cambia como el vencimiento de una venta, con motivo y registro. |
| `note?` | Hasta 300 caracteres. |
| `status`, `voidedAt?`, `voidReason?` | `ACTIVE` o `VOIDED`, terminal. Anular exige motivo. Como al cancelar una venta, lo abonado neto pasa a saldo a favor del cliente. |
| `operationId`, `createdAt` | Idempotencia y fecha de registro. |

Se cobra con abonos y cruces de saldo a favor sobre el mismo libro (`sale_payment_entries` con `openingDebtId`). Su saldo = `amount` (0 si `VOIDED`) − lo pagado neto.

### 3.6 Ajustes, cupo, vencimientos e idempotencia

- `receivable_settings` (F2a-1): `ownerId` (PK), `defaultTermDays` (0 a 365, por defecto **30**), `version`, `createdAt`, `updatedAt`. Se edita, nunca se borra. Si la cuenta no tiene fila se usa 30 y la lectura no la crea.
- `customers."creditLimit"` (F2-1): `BIGINT` nulo o de 1 a 1e12, editado con `PATCH /customers/:id`.
- `receivable_due_date_changes` (F2-1): `id`, `ownerId`, `saleId?` o `openingDebtId?`, `previousDueDate`, `newDueDate`, `reason` (3 a 300), `operationId`, `createdAt`. Solo inserción.
- `sale_money_operations` (F2a-1): `(ownerId, operationId)` PK, `requestId` con `UNIQUE (ownerId, requestId)`, `kind`, `resourceId`, `requestHash` (SHA-256 sin `requestId`), `responseSnapshot`, `createdAt`. Solo inserción. **Desde S-2** (10/12/2026) `responseSnapshot` es `{ receiptFormat: 2, … }` con solo identificadores, estados e importes (la venta, el abono, la deuda inicial o el cambio de vencimiento se guardan por id; las cifras del cliente y los repartos, como importes); al repetir, esos recursos se leen de nuevo. Los recibos anteriores se devuelven tal cual. Los pagos dentro de `confirm`, `deliver`, `cancel`, `returns` y la conversión usan el recibo existente de esa operación de venta.

## 4. Estados de la venta y efecto de los pagos

La máquina de estados de Ventas **no cambia**. Los pagos añaden una etapa de cobro derivada, que no se guarda:

| Estado de la venta | Etapa de cobro | Qué significa el saldo |
| --- | --- | --- |
| `DRAFT` | — | No admite pagos. |
| `CONFIRMED` | «Por cobrar del pedido» si saldo > 0; «Pagada» si 0 | Todavía no es deuda; no tiene vencimiento ni cuenta en Cartera. Admite anticipos. |
| `DELIVERED` (incluida «Devuelta parcialmente») | «Fiada» / «Vencida» si saldo > 0; «Pagada» si 0; «Por devolver» si sobra dinero y no hay cliente | Es deuda del cliente, con vencimiento. |
| `CANCELLED`, `RETURNED` | «Sin saldo» o «Por devolver» (sin cliente) | El total efectivo es 0; todo lo recibido es excedente. |

| Acción | Estados | Efecto en el dinero |
| --- | --- | --- |
| Confirmar (`confirm`, y la conversión de pedidos: corrección D) | `DRAFT` → `CONFIRMED`/`DELIVERED` | Marca la venta `TRACKED`, registra los pagos y fija `paymentTermDays`. Con entrega inmediata, se aplican las reglas de «Entregar». |
| Anticipo (`payments`) | `CONFIRMED` | Añade `PAYMENT` o `CREDIT_USE`; nunca por encima del saldo. |
| Vincular o cambiar el cliente (corrección B) | `CONFIRMED` | Copia los datos del cliente (instantáneas) al vincular. No se permite si la venta usa saldo a favor del cliente anterior sin anular. |
| Entregar (`deliver`) | `CONFIRMED` → `DELIVERED` | Puede registrar pagos y **vincular un cliente** en el mismo commit (decisión 2). Fija `paymentDueDate`. Si queda saldo, nace la deuda: exige cliente. Después de entregar, el cliente ya no se cambia. |
| Cambiar el vencimiento | `DELIVERED` | Con motivo; queda registrado (decisión 4). |
| Cancelar (`cancel`) | `CONFIRMED` → `CANCELLED` | Lo pagado neto pasa entero a saldo a favor (`EXCESS_TO_CREDIT` + `FROM_SALE`). Sin cliente: «Devolver ahora» (`SALE_REFUND`) o queda «por devolver». **No hay deuda que reducir**: la venta no se había entregado. |
| Devolución parcial (`returns`) | `DELIVERED` | Baja el total efectivo por el valor de venta de lo devuelto (decisión 9). Si lo pagado supera el nuevo total, el exceso va al saldo a favor (o, sin cliente, se devuelve o queda por devolver). Si no, solo baja la deuda. El stock sigue exactamente igual que hoy. |
| Devolución que completa (`returns`) | `DELIVERED` → `RETURNED` | Total efectivo 0: todo lo pagado neto es excedente. |
| Abono, cruce de saldo a favor (F2) | Ventas `DELIVERED` y deudas iniciales con saldo | `RECEIPT_ALLOCATION` o `CREDIT_USE` en uno o varios documentos. |
| Anular un movimiento | Cualquiera salvo `DRAFT` | `REVERSAL` con motivo (sección 5.5). |

Toda operación que cambie el saldo de una venta **sube su versión** (las transiciones con la subida que ya hacen; anticipos, anulaciones, cambios de plazo, de cliente o de vencimiento, abonos y cruces con la suya). Una pantalla con datos viejos recibe `VERSION_CONFLICT`.

## 5. Fórmulas

Todas en el servidor, en BigInt, sobre filas propias del dueño.

### 5.1 Venta

```text
valorDevuelto  = Σ (unitPrice − unitDiscount) × receivedQuantity    de todas las devoluciones (revendible o dañado: decisión 9)
totalEfectivo  = 0                         si CANCELLED o RETURNED
               = total − valorDevuelto     en otro caso
pagadoNeto     = Σ PAYMENT + Σ CREDIT_USE + Σ RECEIPT_ALLOCATION
               − Σ EXCESS_TO_CREDIT − Σ SALE_REFUND
               ± REVERSAL (contrario de la entrada anulada)
saldo          = totalEfectivo − pagadoNeto
porDevolver    = máx(−saldo, 0)            solo en ventas sin cliente
```

- `valorDevuelto` es la misma definición que usa Inicio ([resumen](dashboard-summary.md)), exacta porque un CHECK garantiza `lineTotal = (unitPrice − unitDiscount) × quantity`.
- `total`, `subtotal` y las líneas **no se reescriben nunca**.
- Después de cada operación, si `saldo < 0` y la venta tiene cliente, en la misma transacción se crea `EXCESS_TO_CREDIT` por `−saldo` y el `FROM_SALE` emparejado: la venta queda en 0. Sin cliente, el saldo negativo es «por devolver» y aparece como aviso hasta que se registra la devolución.

Deuda inicial (F2-1): `totalEfectivo` = `amount` (0 si `VOIDED`); el resto igual.

### 5.2 Cliente

```text
deudaCliente          = Σ saldo   de sus ventas TRACKED en DELIVERED y sus deudas iniciales, con saldo > 0
deudaVencida          = Σ saldo   de esos documentos con vencimiento < hoy (Bogotá)
porCobrarDePedidos    = Σ saldo   de sus ventas TRACKED en CONFIRMED
saldoAFavor           = Σ FROM_SALE − Σ USED − Σ REFUND ± REVERSAL
exposiciónParaCupo    = deudaCliente + porCobrarDePedidos + saldo de la venta que se está cobrando
```

- **Vencida:** saldo > 0 y vencimiento < hoy. El día del vencimiento todavía no está vencida. Días de mora = `hoy − vencimiento`.
- **Más antigua primero** (orden de aplicación de abonos y cruces, decisión 10): **fecha de vencimiento** ascendente (`paymentDueDate` de la venta o `dueDate` de la deuda inicial); a igual vencimiento, la entrega o el registro más antiguo; después `id`.
- El cupo se compara con `exposiciónParaCupo`; superarlo pide confirmación (decisión 5, sección 20).
- «Te deben» = Σ `deudaCliente` de la cuenta. «Por cobrar de pedidos» se informa aparte y **no** suma en «Te deben».

### 5.3 Ejemplo principal: venta de $300.000

Venta de $300.000 (2 unidades de $150.000) con cliente y plazo de 30 días. Se confirma y entrega el 1 de diciembre con $100.000 en efectivo y $200.000 fiados.

| Paso | valorDevuelto | totalEfectivo | pagadoNeto | saldo | Deuda | Saldo a favor |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Entrega (1/12): `PAYMENT` 100.000 CASH | 0 | 300.000 | 100.000 | 200.000 | 200.000, vence el 31/12 | 0 |
| Devolución parcial de $150.000 | 150.000 | 150.000 | 100.000 | 50.000 | **50.000** | 0 |
| Devolución del resto ($150.000) → `RETURNED` | 300.000 | 0 | 100.000 → 0 tras `EXCESS_TO_CREDIT` 100.000 | 0 | **0** | **100.000** |

La devolución primero se come la deuda (200.000 → 50.000) y solo lo que sobra después de la deuda pasa a saldo a favor: lo recibido en efectivo (100.000). El ensayo de F2a-1 reproduce este caso.

**Devolución total de una sola vez:** `totalEfectivo` 0, `pagadoNeto` 100.000 → `EXCESS_TO_CREDIT` 100.000. Deuda 0 y saldo a favor 100.000.

**Con abono previo:** tras la entrega, el cliente abona 120.000. `pagadoNeto` 220.000 y deuda 80.000. Luego devuelve $150.000: `saldo` = 150.000 − 220.000 = −70.000 → `EXCESS_TO_CREDIT` 70.000. Deuda 0 y saldo a favor 70.000.

### 5.4 Más ejemplos

- **Pago mixto:** venta de $85.000 → `PAYMENT` 50.000 NEQUI + `PAYMENT` 35.000 CASH (`cashReceived` 50.000; la pantalla muestra cambio de 15.000).
- **Anticipo y cancelación:** venta `CONFIRMED` de $500.000 con anticipo de $200.000 por transferencia. Se cancela: `EXCESS_TO_CREDIT` 200.000 y el cliente tiene $200.000 a favor. «Devolver dinero» $200.000 por Nequi (`REFUND`) deja el saldo en 0. Ningún pago se borra.
- **Saldo a favor usado:** con $70.000 a favor, el cliente compra $90.000: `CREDIT_USE` 70.000 (y `USED` 70.000) + `PAYMENT` 20.000 CASH.
- **Sin cliente:** venta de $60.000 pagada en efectivo y entregada; el comprador la devuelve completa. Quedan $60.000 «por devolver» hasta que se registra `SALE_REFUND` 60.000 CASH.
- **Abono repartido con deuda inicial:** deuda inicial de $50.000 con vencimiento 30/11 y venta fiada de $80.000 con vencimiento 10/12. Abono de $70.000 sin documento elegido: 50.000 a la deuda inicial y 20.000 a la venta. Deuda restante 60.000. Un abono de $140.000 se rechaza (`RECEIPT_EXCEEDS_DEBT`, deuda 130.000).
- **Cruce manual de saldo a favor (decisión 2):** el cliente tiene $30.000 a favor y $60.000 de deuda. El dueño pulsa «Cruzar saldo a favor» en la ficha del cliente: `CREDIT_USE` 30.000 en la deuda más antigua (y `USED` 30.000). Deuda 30.000 y saldo 0. Nunca ocurre solo.

### 5.5 Anulaciones

- **Anular un pago, un uso de saldo, una parte de abono o una devolución directa** crea su `REVERSAL` con motivo.
- **Venta entregada (F2a-3c):** un pago o un uso de saldo solo se anula con **«anular y reemplazar»**: en la misma operación se anula con su motivo y se registra el pago correcto por el **mismo monto** (puede cambiar el medio). La anulación simple responde `VOID_REQUIRES_REPLACEMENT`. Una venta entregada nunca queda con saldo por una anulación. En ventas `CONFIRMED` la anulación simple sigue igual ([sección 18](#18-reglas-de-f2a-3c-decisiones-del-27112026)).
- Si la venta ya había pasado excedente al saldo a favor, la anulación **revierte primero ese excedente** hasta el importe anulado (`REVERSAL` del `EXCESS_TO_CREDIT` y del `FROM_SALE`). Si el cliente ya usó o le devolvieron ese saldo y no le queda suficiente, `409 CREDIT_ALREADY_USED`: primero hay que anular ese uso o esa devolución.
- **Anular un abono** anula todas sus partes en una transacción. Si una falla, no se anula nada.
- **Anular un uso de saldo** devuelve el saldo al cliente (`REVERSAL` del `USED`, emparejada con la `REVERSAL` de la venta).
- **Anular una devolución de dinero** (`REFUND` o `SALE_REFUND`) vuelve a dejar ese dinero a favor o por devolver.
- **Anular una deuda inicial** (F2-1): pasa a `VOIDED` con motivo; lo abonado neto pasa a saldo a favor.
- Las anulaciones nunca se anulan: para corregir, se registra el movimiento de nuevo.

### 5.6 Invariantes

Comprobadas por el servicio bajo el bloqueo de la cuenta y por la base de datos al confirmar la transacción (sección 16):

1. En una venta `TRACKED`: `0 <= pagadoNeto <= total`. Si tiene cliente, además `pagadoNeto <= totalEfectivo` (el exceso debe pasar al saldo a favor en la misma transacción). Sin cliente puede quedar `pagadoNeto > totalEfectivo`: es lo «por devolver».
2. El saldo a favor de cada cliente nunca es negativo.
3. Toda entrada de saldo con venta está emparejada con una entrada de esa venta del mismo tipo, importe y cliente.
4. Los usos de saldo vigentes de una venta son del cliente actual de la venta.
5. Toda fila referencia filas del mismo `ownerId` (FKs compuestas).
6. Una venta `LEGACY` o un borrador no tienen movimientos.
7. Cada abono suma exactamente sus partes (F2-1).

No hay redondeos: todo son pesos enteros y no hay porcentajes ni impuestos.

## 6. Efectivo recibido y cambio

**Corrección E:** el efectivo recibido es un **dato informativo por pago** (`cashReceived`, solo en pagos en efectivo, `>= amount`). El cambio **no se guarda**: es `cashReceived − amount` y solo se muestra en Vender y en el historial de la venta. Nunca suma en ningún total: lo cobrado es `amount`.

## 7. Integración

### 7.1 Vender (cobro)

- Al confirmar: bloque «Cómo pagó» con una o varias filas de medio e importe, «Usar saldo a favor» (si el cliente tiene) y «Fiado» por el resto (desde F2). «Fiado» exige cliente; sin cliente, se puede vincular uno ahí mismo.
- Con saldo pendiente, el plazo aparece con el valor del negocio (30 días) y se puede cambiar; se muestra la fecha de vencimiento que quedará al entregar.
- **Cupo:** antes de confirmar o entregar con fiado, la pantalla lee la cartera del cliente; si `exposiciónParaCupo` supera el cupo, avisa («Supera el cupo en $X») y el dueño decide. El servidor responde `409 CREDIT_LIMIT_EXCEEDED` (`creditLimit`, `currentBalance`, `resultingBalance`) hasta que la petición trae `confirmCreditLimit: true` (sección 20).
- En efectivo, campo opcional «Recibido» y el cambio calculado.
- En una venta `CONFIRMED`: «Registrar anticipo» y «Cambiar cliente». Al entregar, el diálogo muestra lo pendiente y ofrece cobrarlo o, si no hay cliente, vincular uno para fiarle (decisión 2).
- Al cancelar o devolver una venta sin cliente con dinero recibido: «Devolver ahora» (con medio de pago) o dejarlo «por devolver».

### 7.2 Historial de la venta

El detalle añade el bloque **Pagos**: total, valor devuelto, total efectivo, pagado, saldo, etapa, plazo, vencimiento (con sus cambios y motivos), días de mora y la lista cronológica de movimientos (medio, importe, cambio, operación y anulaciones con su motivo). «Anular» pide motivo con el AlertDialog de Radix.

### 7.3 Inicio

- Tarjeta **«Te deben»** (F2): Σ deuda de la cuenta, con «vencido: $X» debajo. Hoy está oculta a propósito (`SummaryCards.tsx`).
- **«Requiere tu atención»**: «n cuentas vencidas» (F2) y «n devoluciones de dinero pendientes» (ventas sin cliente con por devolver, F2a), con «Ver».
- `summary` gana `receivables: { debtTotal, overdueTotal, overdueCount, pendingOrderBalance, creditTotal, refundDueTotal, refundDueCount }` y `modules.receivables`. Sigue siendo `READ ONLY`.
- **Las ventas y la utilidad no cambian:** Inicio sigue contando ventas por confirmación (devengo). Fiar no resta ventas y cobrar no las suma.

### 7.4 Cierre de cuenta (corrección C)

- `GET /auth/close/preview` (solo lectura): lo que le deben (total y por cliente), saldos a favor, dinero por devolver, ventas `CONFIRMED` sin entregar y pedidos sin resolver.
- `POST /auth/close` gana `confirmOpenBalances: boolean`. Si alguna de esas cifras no es cero y no viene en `true`, `409 ACCOUNT_CLOSURE_REQUIRES_CONFIRMATION` con las cifras. Con `true`, cierra.
- El bloqueo actual por pedidos sin resolver **no cambia** (`ACCOUNT_ORDERS_REQUIRE_REVIEW`).
- **Sin botón de exportar hasta F5**: no existe ninguna exportación.
- Cerrar no borra ni transforma pagos, abonos ni saldos.
- El cierre toma el bloqueo único de la cuenta (corrección A, sección 8).

### 7.5 Lo que leerán F5 (Reportes) y F3 (Recordatorios)

- **F5:** cobros por medio y por día, cartera por edades (0–30, 31–60, 61–90, más de 90 días de mora), cobros frente a ventas (caja frente a devengo), saldos a favor, devoluciones de dinero y exportación. Todo sale de los libros sin columnas nuevas.
- **F3:** por documento con saldo: vencimiento, saldo, días de mora, cliente y teléfono. El teléfono que se usaría es el actual de `customers.phone`, con `customerPhoneSnapshot` de la venta como respaldo; F3 lo confirmará. F3 guardará sus propios envíos.

## 8. API

Privada, con cookie HttpOnly y proxy same-origin, `Cache-Control: private, no-store`, Zod estricto (campos desconocidos: 400), cuerpos JSON de hasta 32 KiB y propietario siempre de la sesión. Escrituras con `{operationId, requestId}` e idempotencia de Ventas v2.1: recibo por `(ownerId, operationId)`, hash sin `requestId`, repetición resuelta **antes** de comprobar estado y versión.

```text
payment = { method, amount, methodNote?, reference?, cashReceived? }
refund  = { method, methodNote?, reference? }
```

### F2a-2: pagos de la venta

| Método y ruta | Cuerpo | Efecto |
| --- | --- | --- |
| `POST /sales/:id/confirm` (cambia) | Lo de hoy + `payments[0..10]`, `customerCreditAmount?`, `paymentTermDays?` | Marca `TRACKED`. Σ pagos + saldo usado ≤ total. Con `deliverImmediately`: reglas de `deliver`. |
| `POST /sales/:id/deliver` (cambia) | Lo de hoy + `payments[0..10]`, `customerCreditAmount?`, `customerId?` | Fija `paymentDueDate`. Con saldo > 0: exige cliente (el de la venta o `customerId`); hasta F2, `CREDIT_NOT_ENABLED`. |
| `POST /orders/:orderId/convert-to-sale` (cambia, corrección D) | Lo de hoy + `payments[]`, `customerCreditAmount?`, `paymentTermDays?` | Mismas reglas que `confirm` en `mode` `CONFIRMED`/`DELIVERED`. |
| `POST /sales/:id/cancel`, `…/returns` (cambian) | Lo de hoy + `refundNow?: refund` | Calculan y mueven el excedente; `refundNow` solo sin cliente («Devolver ahora»). La respuesta trae el bloque `payments`. |
| `POST /sales/:id/payments` | `operationId`, `requestId`, `expectedVersion`, `payments[1..10]`, `customerCreditAmount?` | Anticipo; solo `CONFIRMED`. |
| `POST /sales/:id/customer` | `operationId`, `requestId`, `expectedVersion`, `customerId` | Vincular o cambiar el cliente de una venta `CONFIRMED` (corrección B), con instantáneas nuevas. |
| `POST /sales/:id/payments/:entryId/void` | `operationId`, `requestId`, `expectedVersion`, `reason` | Sección 5.5. |
| `PATCH /sales/:id/payment-terms` | `operationId`, `requestId`, `expectedVersion`, `paymentTermDays` | Solo `CONFIRMED`. |
| `POST /sales/:id/refunds` | `operationId`, `requestId`, `expectedVersion`, `amount`, `refund` | Venta sin cliente con por devolver. |
| `POST /customers/:id/credit/refunds` y `…/:entryId/void` | `operationId`, `requestId`, `amount`, `refund` / `reason` | «Devolver dinero» del saldo a favor y su anulación. |
| `GET /sales/:id`, `GET /sales` (cambian) | — | Bloque `payments` con las cifras de 5.1 y, en el detalle, los movimientos. |
| `GET /receivables/settings`, `PUT /receivables/settings` | `{ expectedVersion?, defaultTermDays }` | Plazo por defecto; el `GET` sin fila devuelve 30 y no escribe. |
| `GET /auth/close/preview`, `POST /auth/close` (cambia) | Sección 7.4 | Cierre con vista previa y confirmación. |

### F2-2: cartera

| Método y ruta | Cuerpo o parámetros | Efecto |
| --- | --- | --- |
| `GET /receivables?filter=open\|overdue&cursor` | — | Clientes con deuda, saldo a favor o por cobrar: cifras de 5.2, documento más antiguo y vencimiento más próximo. 25 por página. Totales de la cuenta. |
| `GET /customers/:id/receivables` | — | Documentos con saldo, vencimientos y mora, abonos, saldo a favor y sus movimientos, cupo y exposición. |
| `POST /customers/:id/receipts` | `operationId`, `requestId`, `amount`, `method`, `methodNote?`, `reference?`, `cashReceived?`, `receivedOn?`, `saleId?` o `openingDebtId?`, `expectedDebt?` | Abono por antigüedad o al documento elegido. `amount` ≤ deuda. Con `expectedDebt` distinto de la deuda actual: `409 BALANCE_CHANGED` («Abonar el total» lo envía siempre). |
| `POST /customers/:id/receipts/:receiptId/void` | `operationId`, `requestId`, `reason` | Sección 5.5. |
| `POST /customers/:id/credit/apply` | `operationId`, `requestId`, `amount`, `saleId?` o `openingDebtId?`, `expectedCredit?` | Cruce manual del saldo a favor contra sus deudas (decisión 2), por antigüedad o al documento elegido. |
| `POST /customers/:id/opening-debts` | `operationId`, `requestId`, `amount`, `dueDate`, `note?` | Deuda inicial (decisión 10). |
| `POST /customers/:id/opening-debts/:debtId/void` | `operationId`, `requestId`, `reason` | Anular la deuda inicial. |
| `POST /sales/:id/due-date`, `POST /customers/:id/opening-debts/:debtId/due-date` | `operationId`, `requestId`, `expectedVersion`, `dueDate`, `reason` | Cambiar el vencimiento con registro (decisión 4). |
| `PATCH /customers/:id` (cambia) | + `creditLimit` (cadena o `null`) | Cupo. |

### Errores nuevos

- **400** `INVALID_PAYMENT_INPUT`: Zod, `OTHER` sin nota, `cashReceived` inválido, plazo fuera de 0 a 365, fecha futura, `refundNow` con cliente.
- **404** `PAYMENT_NOT_FOUND`, `RECEIPT_NOT_FOUND`, `CREDIT_ENTRY_NOT_FOUND`, `OPENING_DEBT_NOT_FOUND`, más `NOT_FOUND` y `CUSTOMER_NOT_FOUND`. Lo ajeno responde como inexistente.
- **409** `PAYMENT_EXCEEDS_BALANCE`, `CUSTOMER_REQUIRED_FOR_CREDIT`, `INVALID_PAYMENT_STATE` (también ventas `LEGACY`), `PAYMENT_ALREADY_VOIDED`, `CREDIT_INSUFFICIENT`, `CREDIT_ALREADY_USED`, `CUSTOMER_CHANGE_BLOCKED` (usa saldo del cliente anterior, o la venta ya se entregó), `RECEIPT_EXCEEDS_DEBT`, `NO_OPEN_DEBT`, `BALANCE_CHANGED`, `CREDIT_NOT_ENABLED` (fiado antes de F2), `ACCOUNT_CLOSURE_REQUIRES_CONFIRMATION`, y los existentes `VERSION_CONFLICT`, `INVALID_TRANSITION`, `IDEMPOTENCY_CONFLICT` y `CUSTOMER_ARCHIVED`.
- **500** `SALE_OPERATION_FAILED` / `RECEIVABLES_UNAVAILABLE`. El log lleva solo el código.

### Orden de bloqueo único (corrección A)

Implementado en F2a-2a (26/11/2026); el detalle, el inventario anterior y las pruebas están en la [sección 15.A](#15-correcciones-del-planificador). Toda operación que **mueva dinero o existencias** toma **primero** el bloqueo por cuenta con `lockAccountForMoney(tx, ownerId)` (`catalog-api/src/repositories/account-lock.ts`):

| Paso | Operaciones de dinero y existencias | Cierre de cuenta |
| --- | --- | --- |
| 1 | `pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(ownerId))` | El mismo (`accountClosureMoneyLock`) |
| 2 | `users` `FOR SHARE`, rechazando una cuenta cerrada (`ACCOUNT_CLOSED`) | Pedidos `FOR UPDATE` en orden de `id` |
| 3 | Otros bloqueos de asesoría por cuenta (`inventory-identity-v1`…) | Catálogos `FOR UPDATE` en orden de `id` |
| 4 | Filas `FOR UPDATE`, por tipo y después por `id`: pedido → cliente → venta o deuda inicial → reclamo de garantía (I-6) → orden de servicio (F4-1) → proveedor → compra → deuda inicial con un proveedor (F2c-1) → filas de gastos (plantilla, pago programado, gasto, categoría) → lote → artículos de inventario → unidades con IMEI (I-5a) | `users` `FOR UPDATE` |

- **Por qué el bloqueo de asesoría va antes que `users`:** el cierre de cuenta no puede tomar `users` primero. El trigger `guard_closed_catalog_write` toma `users FOR SHARE` *después* de bloquear el pedido o el catálogo en la emisión de cotizaciones, los cambios de estado del pedido, la anonimización, los pedidos públicos y las ediciones de catálogo. Con `users FOR UPDATE` al principio del cierre, cualquiera de ellas lo trabaría. El bloqueo de asesoría es un punto común anterior a cualquier fila y no lo toma ningún trigger.
- **Qué resuelve:** la conversión de pedidos (`users` → pedido) y el cierre (pedidos → catálogos → `users`) se serializan en el paso 1 y ya no se traban. Una operación que espera mientras se cierra la cuenta obtiene el bloqueo después y falla en el paso 2 con `ACCOUNT_CLOSED`, como antes.
- **Sustituye a `expenses-v1`:** Gastos (todas sus mutaciones y `sync`) usa el mismo bloqueo; su idempotencia no cambia, porque el recibo se sigue buscando bajo un bloqueo exclusivo por cuenta.
- Abono (cliente → varias ventas) y cancelación (venta → cliente) tampoco se cruzarán en F2a-2b: los dos pasan antes por el paso 1.
- **No lo toman**, porque no mueven dinero ni existencias: las lecturas, los borradores (`POST /sales`, `PATCH /sales/:id`), clientes, compatibilidades, fichas comerciales, publicación en catálogos, la hoja de inventario y las cotizaciones.

Las lecturas (`GET`) no escriben y se calculan en una transacción `READ ONLY`.

## 9. Privacidad y aislamiento

- Todo filtra por el dueño de la sesión; las FKs compuestas `(…, ownerId)` impiden mezclar cuentas entre ventas, clientes, saldos y movimientos.
- **No se guardan datos personales nuevos.** `reference`, `methodNote` y `note` son texto libre: la interfaz avisa de no escribir números de tarjeta ni documentos. Nunca se guardan datos de tarjeta.
- Nada de pagos, abonos ni saldos va a los logs; solo códigos de error.
- Cartera solo muestra nombre y teléfono del cliente a su dueño.
- La retención provisional de 12 meses ([decisiones](decisiones.md)) deberá incluir los libros nuevos cuando se automatice la anonimización. Importes y fechas no son datos personales; el vínculo con el cliente sí.

## 10. Ventas anteriores a F2a

- La migración añade `paymentMode` con valor por defecto `LEGACY`, **sin reescribir filas ni ejecutar `UPDATE`**: todas las ventas existentes quedan `LEGACY`. El valor por defecto sigue siendo `LEGACY` para que la API anterior a F2a-2, si sigue publicada tras la migración, no cree ventas «con seguimiento» sin pagos.
- La API de F2a-2 cambia a `TRACKED` cada borrador **al confirmarlo**. Los borradores que ya existían también, porque todavía no se han cobrado.
- **No se inventan pagos.** Una venta `LEGACY` no aparece en Cartera, no tiene saldo y se muestra como «Pago no registrado (venta anterior)». Una `LEGACY` `CONFIRMED` que se entregue después sigue `LEGACY`.
- Cancelaciones y devoluciones de ventas `LEGACY` funcionan igual que hoy y no generan saldo a favor.
- Las deudas que el negocio ya tenía se cargan como **deuda inicial** (F2-1), no reabriendo ventas antiguas.

## 11. Casos límite

| Caso | Resultado |
| --- | --- |
| Pago y cancelación a la vez | Se serializan por el bloqueo de la cuenta. Si va primero el pago, la cancelación lo ve y lo mueve. Si va primero la cancelación, el pago recibe `409 INVALID_PAYMENT_STATE`. |
| Dos abonos simultáneos | Se serializan. El segundo ve la deuda ya reducida; si la supera, `RECEIPT_EXCEEDS_DEBT`; con `expectedDebt`, `BALANCE_CHANGED`. |
| Conversión de pedido y cierre de cuenta a la vez | Se serializan en el paso 1; ya no hay interbloqueo. Si gana el cierre, la conversión falla con `AUTH_REQUIRED`. |
| Doble clic o respuesta perdida | Misma `operationId`: el mismo recibo, sin repetir efectos. La base de datos impide además repetir `(operación, venta, posición)`. |
| Venta sin cliente con saldo al entregar | Se cobra todo o se vincula un cliente en la entrega; si no, `CUSTOMER_REQUIRED_FOR_CREDIT`. |
| Cambiar el cliente de una venta confirmada | Permitido con instantáneas nuevas. Si usó saldo a favor del cliente anterior, primero hay que anular ese uso (la base de datos lo rechaza al confirmar). |
| Cambiar el cliente después de entregar | Rechazado (`CUSTOMER_CHANGE_BLOCKED`; en la base de datos, `SALE_CUSTOMER_LOCKED`). |
| Cliente borrado | No es posible: `DELETE /customers/:id` responde 405 y los clientes se archivan. |
| Cliente archivado con deuda o saldo a favor | Sigue en Cartera con «Archivado». Admite abonos, cruces y devoluciones de dinero; no se usa en ventas nuevas (`CUSTOMER_ARCHIVED`, como hoy). |
| Devolución de una venta ya abonada | Baja la deuda y el resto pasa a saldo a favor (ejemplo con abono previo, 5.3). El abono no se toca. |
| Saldo a favor usado en una venta luego cancelada | Su pagado neto, incluido el saldo usado, vuelve al saldo a favor con `EXCESS_TO_CREDIT`. |
| Anular un pago cuyo excedente ya se devolvió | `CREDIT_ALREADY_USED`: primero se anula la devolución o el uso. |
| Anular un pago en una venta entregada sin cliente | Se permite (es una corrección): queda saldo sin cliente, visible como aviso; se salda con un pago nuevo en la venta. |
| Dinero por devolver sin cliente | Aviso en Inicio hasta que se registra la devolución. |
| Deuda inicial con vencimiento ya pasado | Vencida desde el principio; entra primero en el orden de abonos. |
| Anular una deuda inicial ya abonada | Lo abonado pasa a saldo a favor del cliente. |
| Venta de neto cero | No necesita pagos; saldo 0. |
| Pagar de más en Vender | `PAYMENT_EXCEEDS_BALANCE`. El efectivo de más es `cashReceived` y su cambio, no un pago. |
| Plazo 0 | Vence el mismo día de la entrega; vencida desde el día siguiente. |
| Entrega a las 23:59 de Bogotá | El vencimiento parte del día de Bogotá de `deliveredAt`, no del día UTC. |
| Cuenta cerrada | Toda escritura falla con `AUTH_REQUIRED`. Nada se borra. |
| Redondeos | No hay: pesos enteros. |
| Importes mayores que 2^53 | BigInt de extremo a extremo y cadenas en JSON. |

## 12. Criterios de salida y plan por fases

### Criterios de salida

- Migraciones aditivas, ensayadas sobre la cadena completa en PostgreSQL local desechable, con consulta previa de solo lectura y sin tocar migraciones aplicadas.
- Matriz de dos cuentas: todas las rutas nuevas devuelven 404 o vacío con datos ajenos; las FKs compuestas rechazan mezclas.
- Libros: solo inserción, una anulación por entrada e invariantes de 5.6 al confirmar, también con SQL directo.
- Idempotencia con respuesta perdida y `requestId` nueva en cada operación.
- Concurrencia real con el bloqueo único: pago frente a cancelación, dos abonos, abono frente a devolución, conversión frente a cierre, sin interbloqueos.
- Cifras: los ejemplos de 5.3 y 5.4 como pruebas; «Te deben», vencidas, saldo a favor y por devolver cuadran con un cálculo independiente en SQL; ventas y utilidad de Inicio no cambian. EXPLAIN con 20 000 ventas por cuenta.
- Devoluciones parciales con los mismos movimientos de stock que hoy.
- Interfaz: Vender con pago mixto, anticipo, cambio de cliente, cliente en la entrega, «Devolver ahora»; detalle con anulación; Cartera con abono, «Abonar el total», cruce y deuda inicial; cierre con vista previa; teclado, contraste, 375 y 1440 px.
- lint, typecheck, test y build de los dos paquetes; runbook con el orden migración → API → frontend.

### Fases

| Fase | Contenido | Migración |
| --- | --- | --- |
| **F2a-1 Esquema** (hecho, [sección 16](#16-esquema-f2a-1-implementado)) | Enums, columnas de `"Sale"` con `LEGACY` por defecto, `UNIQUE ("id","userId")`, `sale_payment_entries`, `customer_credit_entries`, `sale_money_operations`, `receivable_settings`, CHECK, FKs compuestas, índices y triggers. Consulta previa, ensayo y [runbook](despliegue-f2a-1.md). | **Sí** |
| **F2a-2a Bloqueo único** (hecho, [15.A](#15-correcciones-del-planificador)) | `lockAccountForMoney` en ventas, conversión, gastos e inventario y `accountClosureMoneyLock` en el cierre; sustituye a `expenses-v1`; ensayo de concurrencia `test:account-lock-postgres`. Sin cambios visibles. | No |
| **F2a-2b API de pagos** (hecho, [sección 17](#17-api-f2a-2b-implementada)) | Pagos en `confirm`, `deliver` y la conversión (D); anticipos; vincular o cambiar el cliente en `CONFIRMED` y en la entrega (B); anulación; excedente en `cancel` y `returns` con «Devolver ahora» o por devolver; saldo a favor como medio y «Devolver dinero»; plazo y ajustes; bloque `payments` en las lecturas (toda operación nueva usa el bloqueo único de F2a-2a); vista previa y confirmación del cierre (C) con saldos a favor, por devolver y ventas sin entregar. **El fiado queda apagado** (`CREDIT_NOT_ENABLED`): sin abonos, una deuda no se podría cobrar. | No |
| **F2a-3 Interfaz de cobro** | «Cómo pagó» en Vender, anticipo, cambio de cliente, cobro y cliente al entregar, «Devolver ahora», pagos en el detalle, anular, «Devolver dinero», aviso de por devolver en Inicio y diálogo de cierre. | No |
| **F2a-4 Pruebas y despliegue** | Ensayos PostgreSQL y de navegador, runbook de F2a-2/3 y `estado.md`. | Requiere F2a-1 aplicada |
| **F2-1 Esquema de cartera** (hecho, [sección 19](#19-esquema-f2-1-implementado)) | `customer_receipts`; valor `RECEIPT_ALLOCATION` y `receiptId`; `customer_opening_debts`, con `saleId` nulo y `openingDebtId` en el libro (CHECK de un documento); `receivable_due_date_changes`; `customers."creditLimit"`; invariantes nuevas en los triggers diferidos. | **Sí** |
| **F2-2 API de cartera** (hecho, [sección 20](#20-api-de-cartera-f2-2-implementada)) | Abonos por vencimiento o al documento elegido, anulación, cruce manual del saldo a favor, deudas iniciales (crear, anular, cambiar vencimiento), cambio de vencimiento de ventas, listados, cupo y **activación del fiado**. | No |
| **F2-3 Cifras e integración** (hecho, [sección 21](#21-cartera-en-inicio-y-en-el-cierre-de-cuenta-f2-3)) | Bloque `receivables` en `summary` y filas de atención; deuda en la vista previa del cierre. | No |
| **F2-4 Interfaz de Cartera** (F2-4a, fiado en Vender y en el detalle: hecho, [sección 22](#22-fiado-en-vender-y-en-el-detalle-de-la-venta-f2-4a); F2-4b, página Cartera: hecho, [sección 23](#23-página-cartera-y-cuenta-del-cliente-f2-4b)) | Página Cartera (menú «Dinero»), ficha de cartera del cliente con «Abonar», «Abonar el total», «Cruzar saldo a favor» y «Deuda inicial»; tarjeta «Te deben»; aviso de cupo en Vender. | No |
| **F2-5 Despliegue** | Runbook y `estado.md`. | Requiere F2-1 aplicada |

**Nota para F2-1:** PostgreSQL no deja usar un valor de enum añadido con `ALTER TYPE … ADD VALUE` en la misma transacción que lo crea. `RECEIPT_ALLOCATION` debe añadirse en una migración propia, o los CHECK y triggers que lo nombren deben comparar con `kind::text`.

## 13. Choques con el código y cómo se resuelven

| # | Choque | Resolución |
| --- | --- | --- |
| 1 | El cliente solo se vincula en el borrador (`sale-customer.ts`) o en la conversión. | Corrección B: vincular o cambiar en `CONFIRMED` y al entregar (F2a-2). La base de datos ya lo admite y congela el cliente tras la entrega. |
| 2 | `"SaleOperation".saleId` es obligatorio y su `id` es global. | Tabla propia `sale_money_operations` (F2a-1). |
| 3 | El cierre de cuenta es de un paso y bloquea con pedidos sin resolver. | Corrección C: vista previa y confirmación (F2a-2). El bloqueo de pedidos no cambia. |
| 4 | No existe exportación. | Corrección C: sin botón de exportar hasta F5. |
| 5 | No hay tabla de ajustes del negocio. | `receivable_settings` (F2a-1). |
| 6 | La conversión admite `mode: DELIVERED` sin pagos. | Corrección D: acepta los mismos pagos que `confirm` (F2a-2). |
| 7 | Solo se cancela una venta `CONFIRMED`; nunca tiene deuda. | Documentado: en la cancelación todo lo recibido es excedente. |
| 8 | Medios de pago: el encargo agrupa «Nequi/Daviplata/transferencia». | Se separan como en Gastos, para que F5 los distinga. |
| 9 | Orden de bloqueo inverso entre cierre y conversión. | Corrección A: bloqueo único por cuenta (F2a-2). |
| 10 | Ventas e Inicio dicen que una devolución «no es un reembolso». | Sigue siendo cierto para las cifras de ventas; los textos de `sales-contract.md` y `dashboard-summary.md` se actualizarán en F2a-2. |
| 11 | Un valor por defecto `TRACKED` haría que la API actual creara ventas «con seguimiento» sin pagos entre la migración y F2a-2. | Valor por defecto `LEGACY`; F2a-2 marca `TRACKED` al confirmar (sección 10). |
| 12 | `test:sales-postgres` exigía que las migraciones de Ventas fueran las últimas y fallaba desde F1a. `test:scheduled-postgres` exigía que F1b fuera la última. | Corregidos en F2a-1: buscan sus migraciones por nombre y aplican las posteriores. |

## 14. Decisiones del dueño

Tomadas el 26/11/2026 sobre las preguntas de la propuesta. Sustituyen a las preguntas abiertas.

| # | Tema | Decisión |
| --- | --- | --- |
| F2-1 | Venta sin cliente con saldo al entregar | Se cobra todo o se vincula un cliente en ese momento para fiarle. |
| F2-1b | Sobrante de una venta sin cliente cancelada o devuelta | «Devolver ahora» o queda «por devolver» como aviso hasta que se devuelva. |
| F2-2 | Saldo a favor contra deudas existentes | Cruce manual con un botón en la ficha del cliente, registrado. Nunca automático. |
| F2-3 | Deudas anteriores a la app | «Deuda inicial» por cliente (monto, vencimiento y nota), cobrable con abonos como cualquier otra y aplicada en orden «más antigua primero» por su fecha de vencimiento. Documento de deuda con el mismo libro de movimientos: se anula con motivo, nunca se edita. Va en F2-1. |
| F2-4 | Cuánto reduce la deuda una devolución | El valor de venta de lo devuelto, revendible o dañado. |
| F2-5 | Vencimiento de una venta entregada | Se puede cambiar con motivo y registro. |

**Interpretación del planificador sobre F2-3:** para que el orden sea uno solo, «más antigua primero» usa la **fecha de vencimiento** en todos los documentos (ventas y deudas iniciales), no la fecha de entrega que proponía el borrador.

## 15. Correcciones del planificador

Incorporadas el 26/11/2026. Prevalecen sobre cualquier texto anterior.

**A. Bloqueo único por cuenta para toda operación con dinero o existencias** (pagos, abonos, cancelaciones, devoluciones, movimientos de inventario, conversión de pedidos y cierre de cuenta), con el orden de la [sección 8](#orden-de-bloqueo-único-corrección-a). Resuelve también el interbloqueo entre cierre de cuenta y conversión de pedidos. **Implementado en F2a-2a** (26/11/2026), sin cambios visibles ni de esquema.

**Inventario de bloqueos antes de F2a-2a** (código del 26/11/2026):

| Operación | Bloqueos, en orden |
| --- | --- |
| Confirmar, entregar, cancelar y devolver una venta | `users` `FOR SHARE` → `"Sale"` `FOR UPDATE` → artículos por `id` `FOR UPDATE` |
| Convertir un pedido en venta | `users` `FOR SHARE` → pedido `FOR UPDATE` → artículos por `id` (en `CONFIRMED`/`DELIVERED`) |
| Crear o editar un borrador | `users` `FOR SHARE` → asesoría `sale-create-v1` (crear) o `"Sale"` `FOR UPDATE` (editar) |
| Gastos: crear, anular, reclasificar, categorías, gastos fijos, pagos programados y `sync` | `users` `FOR SHARE` → asesoría `expenses-v1` → recibo → filas `FOR UPDATE` |
| Movimiento manual de inventario | `users` `FOR SHARE` → artículo `FOR UPDATE` |
| Aplicar un lote de inventario | `users` `FOR SHARE` → asesoría `inventory-identity-v1` → lote → artículos por `id` |
| Confirmar el cliente de un pedido (`customer-confirm`) | pedido `FOR UPDATE` → `users` `FOR SHARE` → asesorías → venta del pedido `FOR UPDATE` |
| Cotización, cambio de estado, anulación o borrado de un pedido | pedido `FOR UPDATE` → (catálogo) → `users` `FOR SHARE` dentro del trigger `guard_closed_catalog_write` |
| Pedido público del catálogo | catálogo `FOR UPDATE`/`FOR SHARE` → productos → artículos `FOR UPDATE` → `users` `FOR SHARE` (trigger) |
| Cierre de cuenta | pedidos `FOR UPDATE` → catálogos `FOR UPDATE` → `users` `FOR UPDATE` |

**Pares que podían trabarse:**
- **Cierre de cuenta contra conversión de pedido** (el único entre operaciones de dinero o existencias): la conversión tenía `users` y esperaba el pedido; el cierre tenía el pedido y esperaba `users` `FOR UPDATE`. El ensayo lo reproduce: con el orden anterior, PostgreSQL aborta una con `40P01` en la primera vuelta forzada.
- Ventas, gastos e inventario entre sí no se trababan: no comparten tipos de fila salvo los artículos, que siempre se bloquean en orden de `id`.

**Después de F2a-2a:** los mismos pasos de la [sección 8](#orden-de-bloqueo-único-corrección-a). Las operaciones de la tabla anterior que mueven dinero o existencias (ventas salvo borradores, conversión, gastos, movimientos y lotes de inventario) empiezan por `lockAccountForMoney`. El cierre empieza por `accountClosureMoneyLock` y después sigue igual. Las demás no cambian.

**Compras (F2c-1, 22/12/2026):** registrar, anular, abonar, revertir un abono y la deuda inicial con un proveedor siguen este orden: `lockAccountForMoney` → `inventory-identity-v1` (solo al registrar equipos con IMEI) → recibo de `purchase_operations` → proveedor → compra → deuda inicial del proveedor → artículos de inventario por `id` → unidades. Lo comprueba `test:account-lock-postgres` (compra contra venta y cierre de cuenta). Detalle: [contrato de Compras, 8](purchases-contract.md#8-concurrencia-idempotencia-y-bloqueos). **Desde F2c-7**, registrar o revertir una devolución al proveedor bloquea también su fila (`supplier_returns`), después de la deuda inicial del proveedor y antes de los artículos.

**Más lento:** dentro de **una misma cuenta**, las operaciones de dinero y existencias ya no corren en paralelo entre sí. Una venta y un gasto, dos ventas de artículos distintos, o una venta y un movimiento de inventario esperan su turno. Antes solo se serializaban los gastos entre sí y las ventas que compartían artículo. Cada operación dura milisegundos, así que la espera es del mismo orden. Las cuentas distintas no se esperan entre sí, y las lecturas y los borradores no esperan.

**Pendiente, fuera de este alcance** (no mueve dinero ni existencias): la publicación de inventario en catálogos toma `users` `FOR SHARE` y después escribe productos, cuyo trigger pide el catálogo `FOR SHARE`. Contra el cierre (catálogos `FOR UPDATE` → `users` `FOR UPDATE`) podría trabarse. Se resuelve igual, tomando `accountClosureMoneyLock` al empezar, si se decide incluirla.

**Pruebas:** `npm.cmd run test:account-lock-postgres`, ocho vueltas de cada par, sin `40P01`:
- control con el orden anterior (se traba);
- cierre contra conversión, forzando las dos órdenes de llegada con una tercera transacción que retiene el pedido, y también en paralelo simple;
- cierre contra confirmar una venta, crear un gasto y mover inventario;
- confirmar contra cancelar la misma venta;
- anular el gasto de un pago programado contra volver a pagarlo;
- dos ventas de la última unidad con una reposición a la vez.

**B. Vincular o cambiar el cliente de una venta `CONFIRMED` antes de entregar**, copiando los datos del cliente al vincular. Tras entregar, el cliente no se cambia. La base de datos (F2a-1) congela el cliente de una venta `TRACKED` entregada, tenga o no deuda: es más estricto que «tras entregar con deuda», y una venta entregada y pagada tampoco necesita cambiar de cliente.

**C. Cierre de cuenta:** vista previa con lo que le deben, saldos a favor, dinero «por devolver» y ventas sin entregar; confirmar cierra. Sin botón de exportar hasta F5.

**D. La conversión de pedido a venta acepta los mismos pagos que confirmar.**

**E. Efectivo recibido:** dato informativo por pago; el cambio solo se muestra.

**Cambios en el plan de fases:** el bloqueo único y la vista previa del cierre pasan a F2a-2. La deuda inicial, el registro de cambios de vencimiento, los abonos y el cupo van en F2-1. El cruce manual del saldo a favor va en F2-2 y no necesita esquema nuevo (usa `CREDIT_USE`).

## 16. Esquema F2a-1 implementado

Migración `20261126100000_sale_payments_ledger` (en `catalog-api/prisma/migrations`), una transacción, **solo añade**. No está aplicada en producción. Despliegue: [runbook de F2a-1](despliegue-f2a-1.md). Consulta previa: [`verify-sale-payments-preflight.sql`](sql/verify-sale-payments-preflight.sql). Ensayo: `npm.cmd run test:sale-payments-postgres`.

| Objeto | Detalle |
| --- | --- |
| Enums | `SalePaymentMode` (`TRACKED`, `LEGACY`), `SalePaymentMethod` (6 medios), `SalePaymentEntryKind` (`PAYMENT`, `CREDIT_USE`, `EXCESS_TO_CREDIT`, `SALE_REFUND`, `REVERSAL`), `CustomerCreditEntryKind` (`FROM_SALE`, `USED`, `REFUND`, `REVERSAL`). |
| `"Sale"` | `paymentMode` `NOT NULL DEFAULT 'LEGACY'`, `paymentTermDays`, `paymentDueDate`; índice único `Sale_id_userId_key`; CHECK `Sale_payment_columns_check`; trigger `sale_payment_columns_guard`. |
| Tablas | `sale_payment_entries`, `customer_credit_entries`, `sale_money_operations`, `receivable_settings`. Todas las FKs `ON DELETE RESTRICT`; las compuestas, también `ON UPDATE RESTRICT`. |
| CHECK | `sale_payment_entries_valid_check` y `_kind_check`, `customer_credit_entries_valid_check` y `_kind_check`, `sale_money_operations_valid_check`, `receivable_settings_valid_check`. |
| Índices únicos | `(id, ownerId)` y `(id, saleId)` / `(id, customerId)` para FKs compuestas; `reversesEntryId` en los dos libros; `(ownerId, operationId, saleId, position)` y `(ownerId, operationId, position)` (idempotencia); parcial `sale_payment_entries_creditEntryId_key` (`WHERE creditEntryId IS NOT NULL`); `(ownerId, requestId)` en los recibos. |
| Triggers inmediatos | Solo inserción (`money_append_only_guard`: `UPDATE`, `DELETE` y `TRUNCATE`) en los dos libros y los recibos; `receivable_settings_guard` (sin borrado, dueño fijo); `sale_payment_entry_insert_guard` (solo ventas `TRACKED` no borrador, anulación válida, emparejamiento con el saldo a favor, `SALE_REFUND` solo sin cliente); `customer_credit_entry_insert_guard` (anulación válida). |
| Triggers diferidos | `sale_payment_entries_balance`, `sale_payment_status_balance` (en `"Sale"`, solo `TRACKED`) y `sale_return_line_payment_balance` comprueban las invariantes 1 y 4 de 5.6 al confirmar; `customer_credit_entries_balance`, las 2 y 3. |

**Diferencias con el borrador:**
- El valor por defecto es `LEGACY` y no hay `UPDATE` de borradores (choque 11).
- Nueva columna `position` para la idempotencia en base de datos.
- `customer_receipts` sin columnas de anulación: solo inserción.
- Las comprobaciones diferidas confían en el bloqueo único de la cuenta (corrección A) para la concurrencia, como en F1b: dos transacciones simultáneas sin ese bloqueo podrían pasar cada una su comprobación.

## 17. API F2a-2b implementada

Implementada el 26/11/2026 sobre el esquema de F2a-1, **sin cambios de esquema ni migraciones**. Código:
- `catalog-api/src/services/sale-payment.ts`: cálculos, libro de movimientos, liquidación del excedente, anulaciones y bloque `payments`;
- `sale-money.service.ts`: operaciones de dinero que no son una transición;
- `sale.service.ts`: confirmar, entregar, cancelar, devolver y convertir;
- `account-closure.service.ts`: vista previa y confirmación.

Ensayo: `npm.cmd run test:sale-payments-api-postgres`.

### Rutas

| Ruta | Cambio |
| --- | --- |
| `POST /api/sales/:id/confirm` | `payments[0..10]` y `customerCreditAmount` opcionales. **Si llega alguno de los dos (también `payments: []`), la venta pasa a `TRACKED`**; si no, sigue el flujo `LEGACY` de siempre, con las mismas respuestas y errores. |
| `POST /api/sales/:id/deliver` | Los mismos campos. Una venta `TRACKED` solo se entrega pagada (`SALE_BALANCE_DUE`); no se fija vencimiento. |
| `POST /api/sales/:id/cancel`, `…/returns` | `refundNow?` (`{method, methodNote?, reference?}`), solo sin cliente. En `TRACKED` liquidan el excedente: con cliente, a saldo a favor; sin cliente, «por devolver» o devuelto en el acto. |
| `POST /api/orders/:orderId/convert-to-sale` | `payments` y `customerCreditAmount` en modo `CONFIRMED`/`DELIVERED` (corrección D); un borrador no los admite (400). |
| `GET /api/sales`, `GET /api/sales/:id` | Bloque `payments`. Con `{ mode: "LEGACY" }` en ventas antiguas. En `TRACKED`: `{ mode, creditSalesEnabled, total, returnedValue, effectiveTotal, paid, balance, refundDue, stage }`. El detalle añade `entries` (con `change` y `voided`) y `customerCredit`. |
| `POST /api/sales/:id/payments` | **Nueva.** Anticipo en `CONFIRMED`. |
| `POST /api/sales/:id/payments/:entryId/void` | **Nueva.** Anula un `PAYMENT`, `CREDIT_USE` o `SALE_REFUND` con motivo (sección 5.5). |
| `POST /api/sales/:id/customer` | **Nueva.** Vincula o cambia el cliente de una venta `CONFIRMED` (corrección B), copiando sus datos. |
| `POST /api/sales/:id/refunds` | **Nueva.** «Devolver dinero» de una venta sin cliente con dinero por devolver. |
| `GET /api/customers/:id/credit` | **Nueva.** Saldo a favor y sus movimientos. |
| `POST /api/customers/:id/credit/refunds`, `…/:entryId/void` | **Nuevas.** «Devolver dinero» del saldo a favor y su anulación. |
| `GET /api/auth/close/preview` | **Nueva** (corrección C). |
| `POST /api/auth/close` | `confirmOpenBalances?`; sin él y con algo abierto, `409 ACCOUNT_CLOSURE_REQUIRES_CONFIRMATION` con `preview`. |

Las operaciones nuevas responden `{ result: { result, idempotent } }` y guardan su recibo en `sale_money_operations`. Las transiciones siguen con el recibo de `"SaleOperation"`.

### Errores

- **400** `INVALID_PAYMENT_INPUT`: Zod en los campos de pago y en las rutas nuevas, y `refundNow` con cliente. El resto de Zod de Ventas sigue en `INVALID_SALE_INPUT`.
- **404** `PAYMENT_NOT_FOUND`, `CREDIT_ENTRY_NOT_FOUND`, `NOT_FOUND`, `CUSTOMER_NOT_FOUND`.
- **409**:
  - `LEGACY_SALE_PAYMENTS_UNSUPPORTED`, `INVALID_PAYMENT_STATE`;
  - `PAYMENT_EXCEEDS_BALANCE`, `SALE_BALANCE_DUE`;
  - `CUSTOMER_REQUIRED_FOR_CREDIT`, `CREDIT_INSUFFICIENT`, `CREDIT_ALREADY_USED`;
  - `PAYMENT_ALREADY_REFUNDED`, `PAYMENT_ALREADY_VOIDED`, `PAYMENT_NOT_VOIDABLE`;
  - `REFUND_EXCEEDS_DUE`, `REFUND_REQUIRES_NO_CUSTOMER`;
  - `CUSTOMER_CHANGE_BLOCKED`;
  - `ACCOUNT_CLOSURE_REQUIRES_CONFIRMATION`;
  - los de siempre: `VERSION_CONFLICT`, `INVALID_TRANSITION`, `IDEMPOTENCY_CONFLICT`.

  Los códigos de error de Ventas que ya existían no cambian.

### Interpretaciones del implementador

1. **`TRACKED` solo si la petición trae pagos.** Así la interfaz publicada hoy, que no los envía, sigue vendiendo como antes hasta F2a-3. Cuando F2a-3 esté publicada y envíe siempre `payments`, se podrá hacer obligatorio en una fase posterior.
2. **Fiado apagado:** constante `CREDIT_SALES_ENABLED = false` en `sale-payment.ts`, el único punto que se cambia en F2-2. Mientras esté apagada:
   - no se fijan `paymentTermDays` ni `paymentDueDate`;
   - no se vincula el cliente en la entrega (decisión 1);
   - no existen `PATCH /sales/:id/payment-terms` ni `GET/PUT /receivables/settings`.

   Todo eso queda para F2, porque sin fiado no tiene efecto.
3. **El motivo es obligatorio** en «Devolver dinero» (de la venta y del saldo a favor) y en toda anulación.
4. **Anular un pago cuyo dinero ya pasó a saldo a favor:**
   - se revierten primero los excedentes enteros, empezando por el más reciente;
   - si se revirtió de más, se vuelve a pasar la diferencia;
   - si el saldo del cliente quedaría negativo: `CREDIT_ALREADY_USED`;
   - sin cliente, con el dinero ya devuelto: `PAYMENT_ALREADY_REFUNDED` (primero se anula la devolución).
5. **Cliente de la venta:**
   - se puede cambiar también en ventas `LEGACY` confirmadas (no es un pago);
   - el cambio exige un `customerId`: no se desvincula un cliente.
6. **Vista previa del cierre:** es una transacción `READ ONLY`, así que comprueba la cuenta abierta con una lectura simple y no con `FOR SHARE`. `requiresConfirmation` se activa con ventas `CONFIRMED` (también las `LEGACY`), lo pendiente o adeudado, el saldo a favor o el dinero por devolver.

### Riesgo de despliegue

- La API de F2a-2b necesita F2a-1 aplicada (lee las tablas y columnas nuevas). Orden: migración F2a-1 → API → frontend F2a-3.
- **Cambio para la interfaz actual:** cerrar una cuenta con ventas confirmadas sin entregar, o con saldos a favor, ahora responde 409 hasta que la interfaz envíe `confirmOpenBalances` (F2a-3). La pantalla actual muestra el mensaje, pero no puede confirmar. Antes, esas cuentas se cerraban sin aviso.
- El resto de la interfaz actual sigue igual: crea ventas `LEGACY` y las lecturas solo añaden el campo `payments`, que el validador del frontend ignora.

## 18. Reglas de F2a-3c (decisiones del 27/11/2026)

Decisiones del dueño, implementadas en F2a-3c sin cambios de esquema. Prevalecen sobre la interpretación 1 de la sección 17 y sobre la corrección D en lo que toca a entregar.

| Regla | Comportamiento | API |
| --- | --- | --- |
| **Pagos obligatorios al confirmar** | Toda confirmación nueva queda `TRACKED`. Sin `payments` ni `customerCreditAmount` responde `400 PAYMENTS_REQUIRED` y no escribe nada. Un anticipo de 0 es `payments: []` («Confirmar, entregar después»). Los recibos de confirmaciones anteriores se siguen repitiendo igual, y las ventas `LEGACY` ya confirmadas se entregan como antes. | `POST /sales/:id/confirm` |
| **Conversión de pedidos** | `mode: CONFIRMED` crea una venta `TRACKED` (sin pagos, con anticipo de 0) que se cobra y entrega desde su detalle en Historial. `mode: DELIVERED` responde `409 ORDER_CONVERSION_DELIVERY_REMOVED` sin crear nada. El borrador no cambia. | `POST /orders/:orderId/convert-to-sale` |
| **Anular y reemplazar** | Una operación idempotente, en una transacción y con el bloqueo de la cuenta: `REVERSAL` del pago o uso de saldo con su motivo y un `PAYMENT` nuevo por el mismo monto (otro monto: `409 REPLACEMENT_AMOUNT_MISMATCH`). El recibo es de `sale_money_operations` (`SALE_PAYMENT_REPLACE`, hash sin `requestId`). En efectivo, `cashReceived` y el cambio siguen siendo informativos. | `POST /sales/:id/payments/:entryId/replace` con `{operationId, requestId, expectedVersion, reason, payment}` |
| **Anulación simple en una venta entregada** | Un `PAYMENT` o `CREDIT_USE` de una venta `DELIVERED` responde `409 VOID_REQUIRES_REPLACEMENT`. Las devoluciones de dinero (`SALE_REFUND`) se siguen anulando solas: no crean saldo. | `POST /sales/:id/payments/:entryId/void` |
| **Reparación de saldos anteriores** | Una venta `DELIVERED` que ya tiene saldo (anulaciones simples anteriores a esta regla) admite `payments`, nunca por encima del saldo. Con saldo 0, `INVALID_PAYMENT_STATE`: no se puede crear un saldo nuevo. | `POST /sales/:id/payments` |

**Puntos que confirman ventas** (revisados el 27/11/2026): `POST /sales/:id/confirm` (Vender, siempre con pagos) y `POST /orders/:orderId/convert-to-sale` (Pedidos, con `payments: []`). No hay otros.

**Ensayo:** `test:sale-payments-api-postgres` (etapas `VOID_AND_REPLACE`, `PAYMENTS_REQUIRED_AND_LEGACY` y `ORDER_CONVERSION_WITH_PAYMENTS`), con `test:sales-postgres`, `test:sale-payments-postgres` y `test:account-lock-postgres` adaptados a la regla.

### 18.1 F2a-4: reintento de la conversión y reemplazo por el mismo método (30/11/2026)

Sin cambios de esquema. Cada lado funciona con la versión anterior del otro (API y frontend se publican a la vez).

| Regla | Comportamiento | Lado |
| --- | --- | --- |
| **Reintento de la conversión** | El panel de Pedidos conserva el mismo `operationId` en todos los reintentos de una misma conversión (pedido + modo + aceptación de precios) y envía un `requestId` nuevo en cada intento. La clave solo se libera con una respuesta definitiva: éxito o un error 4xx de negocio. Sin conexión, 5xx (incluido el del proxy cuando la API corta la respuesta), 401, 408 y 429 no son definitivos. Si la respuesta se perdió después de crear la venta, el reintento recibe la misma venta (`idempotent: true`). | Frontend |
| **`ORDER_ALREADY_CONVERTED` con `saleId`** | El 409 añade el campo opcional `saleId`: la venta que ya existe para el pedido, buscada solo entre las del dueño autenticado. Los campos `success`, `error` y `message` no cambian. Otra cuenta recibe `404 ORDER_NOT_FOUND` sin `saleId`. | `POST /orders/:orderId/convert-to-sale` |
| **Aviso «ya se convirtió»** | El panel muestra «Este pedido ya se convirtió en venta» y abre `/dashboard/ventas/historial?venta=<uuid>`. Sin `saleId` (API anterior) o con un id que no es un UUID, muestra el mismo mensaje con un enlace a Historial y recarga los pedidos. Ningún código de error se muestra en crudo. | Frontend |
| **Anular y reemplazar: método distinto** | Se preselecciona el primer método, en el orden de los botones (Efectivo, Nequi, Daviplata, Banco, Tarjeta), distinto del pago anulado; «Transferencia» abre en un medio distinto del anulado. Si el método elegido es el anulado, «Anular y registrar» queda desactivado con «Elige un método distinto al anulado» y no se envía nada. Reemplazar un uso de saldo a favor admite cualquier método. La API no cambia: sigue aceptando el mismo método. | Frontend |

**Pruebas:** `sale-conversion.test.ts` y `order-conversion.controller.test.ts` (API), etapa `ORDER_CONVERSION_WITH_PAYMENTS` de `test:sale-payments-api-postgres`, `verify-order-conversion-ui.mjs` y `verify-sale-detail-ui.mjs` (frontend) y los bloques F2a-4 de `test:sale-detail-browser`.

## 19. Esquema F2-1 implementado

Migración `20261130100000_receivables_portfolio` (30/11/2026), una transacción, **solo añade** y no reescribe filas. Aplicada en producción por el dueño el 30/11/2026. Despliegue: [runbook de F2-1](despliegue-f2-1.md). Consulta previa: [`verify-receivables-preflight.sql`](sql/verify-receivables-preflight.sql). Ensayo: `npm.cmd run test:receivables-schema-postgres`. Sin API ni interfaz; el fiado sigue apagado (`CREDIT_SALES_ENABLED = false`).

| Objeto | Detalle |
| --- | --- |
| Enums | `SalePaymentEntryKind` gana `RECEIPT_ALLOCATION` (las CHECK lo comparan como `"kind"::text`: PostgreSQL no deja usar un valor nuevo en la misma transacción). Nuevo `OpeningDebtStatus` (`ACTIVE`, `VOIDED`). |
| `customers` | `creditLimit` `BIGINT` nulo, CHECK `customers_creditLimit_check` (0 a 1e12). |
| `customer_opening_debts` | Deuda inicial (3.5): `amount` 1 a 1e12, `dueDate` (2000 a 2100), `note` hasta 300, `status`, `voidedAt` y `voidReason` (3 a 300) juntos solo en `VOIDED`, `version`, `operationId` único por dueño. FK `(customerId, ownerId)`. Trigger `customer_opening_debt_guard`: no se borra; `amount`, `note`, cliente y dueño no cambian; `VOIDED` es terminal; todo cambio sube `version`. |
| `customer_receipts` | Abono (3.4): `amount`, `method` y nota, `reference`, `cashReceived` (solo efectivo, `>= amount`), `receivedOn` (desde 2000, nunca futura en Bogotá), `targetSaleId` o `targetOpeningDebtId` (como mucho uno), `operationId` único por dueño. Solo inserción. El objetivo es una venta `TRACKED` entregada del mismo cliente o una deuda inicial activa del mismo cliente (FK `(targetOpeningDebtId, customerId)`). |
| `receivable_due_date_changes` | Registro de cambios de vencimiento (3.6): exactamente un documento, fechas distintas, motivo 3 a 300, `operationId` único por dueño. Solo inserción; solo sobre ventas `TRACKED` entregadas o deudas activas. |
| `sale_payment_entries` | `saleId` pasa a nulo; `openingDebtId` y `receiptId` nuevos. CHECK `sale_payment_entries_document_check` (un documento) y `_kind_check` sustituida: `RECEIPT_ALLOCATION` lleva `receiptId` y ningún medio, y solo ella lo lleva. FKs `(openingDebtId, ownerId)`, `(receiptId, ownerId)` y `(reversesEntryId, openingDebtId)`; idempotencia `(ownerId, operationId, openingDebtId, position)`. |
| `customer_credit_entries` | `openingDebtId` nuevo, FK `(openingDebtId, customerId)`: el saldo a favor solo se cruza con deudas de su cliente. `_kind_check` sustituida: `FROM_SALE` y `USED` nombran exactamente un documento. |
| Índices de cartera | Parciales `Sale_receivables_due_idx` y `Sale_receivables_customer_due_idx` (ventas `TRACKED` entregadas por vencimiento, de la cuenta y por cliente) y `customer_opening_debts_active_due_idx`; además, deudas por `(ownerId, customerId, dueDate)`, libro por deuda y abonos por cliente. El saldo no se indexa: se deriva del libro por documento (sección 2). |
| Triggers sustituidos | `sale_payment_entry_insert_guard` (deudas: solo abonos, saldo a favor, excedente al anular y anulaciones; nada nuevo en una deuda anulada; `RECEIPT_ALLOCATION` solo en ventas entregadas, del cliente del abono y en el documento elegido), `customer_credit_entry_insert_guard`, `sale_payment_balance_check` (cuenta `RECEIPT_ALLOCATION`), `sale_payment_balance_trigger` y `customer_credit_balance_trigger` (emparejamiento por documento). |
| Invariantes al confirmar | `opening_debt_balance_check`: `0 <= pagado <= amount` (0 si `VOIDED`): un abono o cruce por encima de la deuda no se confirma, y anular exige pasar lo pagado al saldo a favor. `customer_receipt_allocation_check`: abono = Σ partes (invariante 7). `receivable_due_date_logged_trigger`: un vencimiento ya fijado (venta o deuda) solo cambia con su registro (mismas fechas) en la misma transacción. |

**Correcciones al texto anterior:**
- **El cruce manual sí necesita esquema** (contradice la nota «Cambios en el plan de fases» de la sección 15): `USED` exigía `saleId`, así que cruzar contra una deuda inicial, y pasar a saldo a favor lo pagado de una deuda anulada, necesitan `customer_credit_entries."openingDebtId"`. Se añade en F2-1.
- **Cupo de 0 a 1e12** (3.6 decía 1 a 1e12), por indicación del dueño del 30/11/2026: 0 es válido y avisa con cualquier fiado; nulo sigue siendo «sin cupo».
- **La deuda inicial tiene `version` y `updatedAt`**: la API de F2-2 (sección 8) envía `expectedVersion` al cambiar su vencimiento.
- **Un abono con documento elegido va entero a ese documento.** Sin documento, F2-2 lo reparte por vencimiento.

**Compatibilidad:** el código publicado escribe filas que cumplen las reglas nuevas y nunca cambia un vencimiento fijado. El código de esta rama omite `creditLimit` en las respuestas de clientes (`customerResponseOmit`), porque JSON no admite `BigInt`. La API nueva necesita la migración antes del push.

## 20. API de cartera F2-2 implementada

Implementada el 01/12/2026 en la rama `f2-2`, sobre el esquema de F2-1 ya aplicado. **Sin migración ni cambios de esquema.** Sin interfaz (F2-3 y F2-4). Código:
- `catalog-api/src/services/receivables.ts`: reglas puras (orden «más antigua primero», reparto, estados, cursor, extracto).
- `receivables.service.ts`: operaciones y lecturas.
- `routes/receivables.routes.ts` y `schemas/receivables.schema.ts`.
- En `sale.service.ts`: fiado al entregar, plazo y vencimiento.
- En `customer.repository.ts`: cupo en las respuestas.

Ensayo: `npm.cmd run test:receivables-api-postgres`.

### 20.1 Decisiones del dueño (01/12/2026)

| Tema | Decisión | Sustituye a |
| --- | --- | --- |
| Cupo superado | La API responde `409 CREDIT_LIMIT_EXCEEDED` con `creditLimit`, `currentBalance` (exposición antes de esta venta) y `resultingBalance`, sin escribir nada. Continúa solo con `confirmCreditLimit: true`. | Decisión 5 y 7.1 («el servidor no bloquea y devuelve `creditLimitExceeded`») |
| Cómo se pide el fiado | Campo explícito `creditAmount` en `confirm` (con `deliverImmediately`) y `deliver`: el saldo que queda fiado, igual al saldo tras los pagos. Sin él, un saldo al entregar sigue siendo `SALE_BALANCE_DUE`. El fiado sigue sin ser un medio de pago: no hay movimiento de fiado en el libro. | Sección 8 («con saldo > 0: exige cliente»), que hacía deuda de cualquier saldo |

**Por qué el campo explícito:** el frontend publicado ya entrega ventas `TRACKED` y cuenta con `SALE_BALANCE_DUE`. Un «Sí, entregar» con datos viejos o un cobro corto no debe crear una deuda sin que nadie la pida.

### 20.2 Rutas

Todas bajo `/api`, privadas, con `Cache-Control: private, no-store` y Zod estricto. Importes COP en cadena y fechas `AAAA-MM-DD` de Bogotá.

Las escrituras siguen el orden de bloqueo de Agents.md, todo en una transacción:
1. `lockAccountForMoney`;
2. recibo en `sale_money_operations` (se repite antes de cualquier comprobación; hash sin `requestId`);
3. cliente `FOR SHARE`;
4. ventas por `id` `FOR UPDATE`;
5. deudas iniciales por `id` `FOR UPDATE`.

Responden `{ result: { result, idempotent } }`. Las lecturas son `READ ONLY` y responden `{ result }`.

| Ruta | Entrada | Salida | Errores propios |
| --- | --- | --- | --- |
| `GET /receivables` | `filter` (`all`, `open`, `overdue`, `due_soon`, `current`, `credit`), `q` (nombre o teléfono), `cursor` | `asOf`, `customers[]` (`debt`, `overdue`, `pendingOrderBalance`, `credit`, `creditLimit`, `documents`, `oldestDueDate`, `nextDueDate`, `status`, `daysOverdue`, `daysToDue`), `nextCursor`, `pageSize` (25) | 400 `INVALID_RECEIVABLES_QUERY` |
| `GET /receivables/summary` | — | `debtTotal` («Te deben»), `debtCustomers`, `overdueTotal`, `overdueCustomers`, `pendingOrderBalance`, `creditTotal`, `creditCustomers`, `collectedThisMonth`, `receiptsThisMonth` | — |
| `GET /receivables/settings` | — | `defaultTermDays` (30 sin fila), `version` (0 sin fila), `updatedAt` | — |
| `PUT /receivables/settings` | `defaultTermDays` (0 a 365), `expectedVersion?` | Lo mismo | 409 `VERSION_CONFLICT` |
| `GET /customers/:id/receivables` | — | Extracto: cifras, `creditLimit`, `creditLimitExceeded`, `documents` abiertos, `movements` con saldo acumulado, `openingDebts`, `receipts` con sus partes, `dueDateChanges`, `creditEntries`, `creditBalance` | 404 `CUSTOMER_NOT_FOUND` |
| `POST /customers/:id/receipts` | `operationId`, `requestId`, `amount`, `method`, `methodNote?`, `reference?`, `cashReceived?`, `receivedOn?`, `saleId?` o `openingDebtId?`, `expectedDebt?` | `receipt`, `allocations[]`, `customer` (cifras) | 400 fecha futura; 404 `NOT_FOUND`, `OPENING_DEBT_NOT_FOUND`; 409 `RECEIPT_EXCEEDS_DEBT` (con `debt`), `NO_OPEN_DEBT`, `BALANCE_CHANGED` (con `debt`) |
| `POST /customers/:id/receipts/:receiptId/void` | `operationId`, `requestId`, `reason` | `receipt` (`voided`), `customer` | 404 `RECEIPT_NOT_FOUND`; 409 `PAYMENT_ALREADY_VOIDED`, `CREDIT_ALREADY_USED` |
| `POST /customers/:id/credit/apply` | `operationId`, `requestId`, `amount`, `saleId?` o `openingDebtId?`, `expectedCredit?` | `allocations[]`, `customer` | 409 `CREDIT_INSUFFICIENT`, `PAYMENT_EXCEEDS_BALANCE` (con `debt`), `NO_OPEN_DEBT`, `BALANCE_CHANGED` |
| `POST /customers/:id/opening-debts` | `operationId`, `requestId`, `amount`, `dueDate`, `note?` | La deuda con su `balance` | 409 `CUSTOMER_ARCHIVED` |
| `POST /customers/:id/opening-debts/:debtId/void` | `operationId`, `requestId`, `reason` | `debt`, `credit` | 404 `OPENING_DEBT_NOT_FOUND`; 409 `OPENING_DEBT_ALREADY_VOIDED`, `CREDIT_ALREADY_USED` |
| `POST /customers/:id/opening-debts/:debtId/due-date` | `operationId`, `requestId`, `expectedVersion`, `dueDate`, `reason` | `debt`, `change` | 409 `VERSION_CONFLICT`, `DUE_DATE_UNCHANGED`, `OPENING_DEBT_ALREADY_VOIDED` |
| `POST /sales/:id/due-date` | Igual | La venta con `payments` y `dueDateChanges` | 404 `NOT_FOUND`; 409 `VERSION_CONFLICT`, `DUE_DATE_UNCHANGED`, `INVALID_PAYMENT_STATE`, `LEGACY_SALE_PAYMENTS_UNSUPPORTED` |
| `PATCH /sales/:id/payment-terms` | `operationId`, `requestId`, `expectedVersion`, `paymentTermDays` | La venta | 409 `VERSION_CONFLICT`, `INVALID_PAYMENT_STATE`, `LEGACY_SALE_PAYMENTS_UNSUPPORTED` |
| `POST /sales/:id/confirm` (cambia) | + `paymentTermDays?`; con `deliverImmediately`: `creditAmount?`, `confirmCreditLimit?` | La venta | 409 `CREDIT_AMOUNT_MISMATCH` (con `balance`), `CREDIT_LIMIT_EXCEEDED`, `CUSTOMER_REQUIRED_FOR_CREDIT` |
| `POST /sales/:id/deliver` (cambia) | + `customerId?`, `creditAmount?`, `confirmCreditLimit?` | La venta | Los anteriores, `CUSTOMER_CHANGE_BLOCKED` y `CUSTOMER_ARCHIVED` |
| `POST /orders/:orderId/convert-to-sale` (cambia) | + `paymentTermDays?` (no en un borrador) | Igual que antes | — |
| `PATCH /customers/:id` (cambia) | + `creditLimit`: cadena de 0 a 1e12, `""` o `null` = sin cupo | El cliente con `creditLimit` en cadena | 400 `INVALID_CUSTOMER_INPUT` |

**Errores comunes a todas:**
- 400 `INVALID_PAYMENT_INPUT`;
- 401 `AUTH_REQUIRED` (sesión o cuenta cerrada);
- 404 `CUSTOMER_NOT_FOUND`;
- 409 `IDEMPOTENCY_CONFLICT`;
- 500 `RECEIVABLES_UNAVAILABLE` (al log solo va el código).

Cada código lleva un `message` en español. Un error de la base de datos nunca llega en crudo. Lo ajeno responde como inexistente.

**Cupo en todas las respuestas:** `creditLimit` sale como cadena o `null` en `/customers` (alta, lista, detalle, edición, archivo), en la revisión del cliente de un pedido y en el cliente vinculado de `/sales`. Sustituye a `customerResponseOmit` de F2-1.

**Entrega:**
- Toda entrega `TRACKED` fija `paymentDueDate` = día de Bogotá de la entrega + `paymentTermDays`, aunque esté pagada (3.1).
- Confirmar fija `paymentTermDays`: el de la petición o el del negocio.
- `CREDIT_SALES_ENABLED` está encendido, y `payments.creditSalesEnabled` es `true`.

### 20.3 Diferencias del encargo con el contrato (manda el contrato)

| Encargo | Contrato y lo implementado |
| --- | --- |
| `RECEIPT_EXCEEDS_BALANCE` | `RECEIPT_EXCEEDS_DEBT` (5.4 y 8), con `debt` para «Abonar el total». |
| Fiado como método `CREDIT` del pago mixto | El fiado no es un medio (3.2): campo `creditAmount` (decisión 20.1). |
| Cupo: aviso que solo continúa con confirmación | Era «no bloquea»; el dueño eligió la confirmación (20.1). |
| Conectar «Te deben» en Inicio si hay sitio | La tarjeta existe oculta (`SummaryCards.tsx`), pero el bloque `receivables` de `summary` es de F2-3 (fases). No se conectó. |
| Lista con estados y búsqueda | El contrato solo nombraba `filter=open\|overdue`. Se añadieron `due_soon`, `current`, `credit`, `all` y `q`, y el resumen como ruta propia, además de los totales que pedía el contrato. |
| Usar saldo a favor en una venta nueva | Ya existía en F2a (`customerCreditAmount`); no cambió. |
| Devolver dinero | Sigue como en F2a. |

### 20.4 Interpretaciones del implementador

1. **El cupo solo se comprueba al entregar con fiado:**
   - la exposición es la deuda del cliente (esta venta incluida) más sus pedidos por cobrar;
   - confirmar sin entregar no pide `creditAmount` ni comprueba el cupo, porque la deuda nace al entregar;
   - `creditAmount` sin `deliverImmediately` es un 400 en la ruta.
2. **Con `expectedDebt` y un documento elegido** se compara con el saldo de ese documento; sin documento, con la deuda total del cliente.
3. **Cruce de saldo a favor por encima de la deuda:** `PAYMENT_EXCEEDS_BALANCE` con `debt`. El contrato no nombraba el código.
4. **Deuda inicial:**
   - no se crea para un cliente archivado (`CUSTOMER_ARCHIVED`), como una venta nueva;
   - abonos, cruces y cambios de vencimiento sí se admiten para archivados;
   - abonos y cruces suben la `version` de cada documento que tocan, ventas y deudas iniciales (4).
5. **Anular un abono** revierte todas sus partes. Si una parte ya había pasado a saldo a favor (venta devuelta o deuda anulada), se recupera primero ese excedente. Si el cliente ya lo usó: `CREDIT_ALREADY_USED`. Una anulación repetida es `PAYMENT_ALREADY_VOIDED`.
6. **Venta entregada antes de F2-2 sin vencimiento** (saldos reparados de F2a-3c): cuenta como vencida desde el día de su entrega. Al cambiarle el vencimiento, ese día queda como fecha anterior en el registro.
7. **Estados de la lista:**
   - `OVERDUE`: algún documento vencido;
   - `DUE_SOON`: el próximo vence en 7 días o menos (el día del vencimiento cuenta como «vence hoy»);
   - `CURRENT`: al día;
   - `NO_DEBT`: solo saldo a favor o pedidos por cobrar.

   Orden: `OVERDUE`, `DUE_SOON`, `CURRENT`, `NO_DEBT`; después el vencimiento más antiguo y el `id`. Cursor por clave compuesta.
8. **«Cobrado este mes»** es la suma de los abonos no anulados con `receivedOn` en el mes actual de Bogotá. Los pagos al vender no cuentan: son ventas, no cartera.
9. **Extracto:**
   - una venta entra al entregarse con lo que quedó fiado: el total menos lo pagado antes o en la operación de entrega;
   - después siguen sus abonos, cruces, devoluciones, excedentes y anulaciones, en orden;
   - una deuda inicial entra con su monto y, si se anula, sale con él;
   - no aparecen las ventas pagadas del todo al entregar y sin pagos posteriores;
   - el saldo acumulado termina en la deuda del cliente;
   - no está paginado.
10. **Fechas en SQL como texto** (`'AAAA-MM-DD'::date`): un `Date` se convertía con la zona horaria de la sesión y en un servidor con hora de Bogotá corría un día. El ensayo lo detectó.

### 20.5 Rendimiento (EXPLAIN ANALYZE)

Datos del ensayo, en un clúster PostgreSQL 17 local:
- una cuenta con 20 000 ventas `TRACKED` entregadas, 500 clientes, 500 deudas iniciales y 20 000 pagos;
- otra cuenta con 100 000 ventas, para que `"Sale"` no sea casi toda de la cuenta medida.

| Consulta | Tiempo | Plan |
| --- | ---: | --- |
| Lista (primera página) | 123 ms | `Index Scan using "Sale_receivables_customer_due_idx"` (índice parcial de F2-1) para las 20 000 ventas. El tiempo se va en el `HashAggregate` del libro por venta (~55 ms) y en agrupar por cliente (~40 ms). Sin `Seq Scan` sobre `"Sale"`. |
| Resumen | 112 ms | Mismo plan para los documentos. Los pedidos por cobrar usan `Sale_userId_status_createdAt_idx`. |

Los saldos se derivan del libro en cada lectura (sección 2). Si una cuenta crece mucho, se puede añadir una vista materializada sin cambiar el contrato.

### 20.6 Despliegue y compatibilidad

- **Sin migración:** usa el esquema de F2-1, ya aplicado. La API se publica sola.
- **API nueva con el frontend publicado:**
  - el frontend publicado nunca envía `creditAmount`, así que una entrega con saldo sigue respondiendo `SALE_BALANCE_DUE` como hoy;
  - las ventas entregadas traen ahora `paymentTermDays` y `paymentDueDate`, y `creditSalesEnabled: true`. El validador de pagos del frontend solo exige que sea booleano;
  - `creditLimit` aparece en clientes y ventas. Los lectores del frontend copian campos conocidos e ignoran los demás (`customer-sales.mjs`, `order-customer-review.mjs`);
  - un detalle de venta con `RECEIPT_ALLOCATION` ya era válido (`sale-detail-ui.mjs`).
- **Frontend publicado con la API anterior:** sin cambios, porque esta fase no toca el frontend.
- **Vista previa del cierre:** ya cuenta las ventas entregadas con saldo; las deudas iniciales se añaden en F2-3 ([sección 21](#21-cartera-en-inicio-y-en-el-cierre-de-cuenta-f2-3)).

### 20.7 Lo que queda

- **F2-3:**
  - bloque `receivables` en `summary` y tarjeta «Te deben» en Inicio;
  - filas de atención («n cuentas vencidas»);
  - deudas iniciales en la vista previa del cierre.
- **F2-4:**
  - página Cartera con lista, filtros y búsqueda;
  - ficha del cliente con extracto, «Abonar», «Abonar el total», «Cruzar saldo a favor», «Deuda inicial», cambiar vencimiento y anular;
  - en Vender, fiado con `creditAmount`, plazo, aviso de cupo y confirmación;
  - cupo en la ficha del cliente;
  - ajuste del plazo del negocio.
- **Fuera de esta fase:**
  - anular un cruce de saldo a favor sobre una deuda inicial: no hay ruta, y en ventas entregadas aplica «anular y reemplazar» de F2a-3c;
  - `generate-openapi.ts` no se actualizó, porque regenerar borra contenido escrito a mano: `openapi.json` se editó a mano.

## 21. Cartera en Inicio y en el cierre de cuenta (F2-3)

Implementada el 01/12/2026 en la rama `f2-3`, sobre `main` en `058933b` (F2-2 publicada). **Sin migración ni cambios de esquema.** Ensayo: `npm.cmd run test:dashboard-receivables-postgres`.

### 21.1 API

- **`GET /dashboard/summary`** gana el bloque opcional `receivables` y `modules.receivables` ([resumen de Inicio](dashboard-summary.md)):
  - `debtTotal` y `debtCustomers`: «Te deben» y cuántos clientes deben;
  - `overdueTotal` y `overdueCount`: lo vencido y cuántas cuentas (clientes) tienen algo vencido;
  - `pendingOrderBalance` y `creditTotal`: aparte.
- **Sin lógica duplicada:** `readReceivablesSummary(tx, ownerId, today)` en `receivables.service.ts` ejecuta el `summarySql` de F2-2. La usan `GET /receivables/summary` y el resumen de Inicio, este dentro de su misma transacción `READ ONLY` y con el día de Bogotá del reloj de la base. El ensayo comprueba que las dos respuestas coinciden.
- **`GET /auth/close/preview`** gana `openingDebts: { total, count }`: las deudas iniciales activas con saldo, calculadas con el mismo SQL de documentos de F2-2 (`openOpeningDebts`). Una deuda inicial abierta también exige `confirmOpenBalances` al cerrar. Los saldos a favor ya contaban (`customerCredit`), incluido el que deja una deuda inicial anulada.
- La API no exige nada nuevo al frontend.

**Diferencia con 7.3:** de `refundDueTotal` y `refundDueCount`, el resumen de Inicio no los incluye: el dinero por devolver sigue en la vista previa del cierre y en el detalle de cada venta.

### 21.2 Interfaz

- **Tarjeta «Te deben»:**
  - naranja, como en la maqueta de Inicio, y entre Utilidad y Gastos;
  - debajo del monto, «Vencido: $X» en rojo si es mayor que 0 (si no, «Nada vencido») y «n clientes te deben»;
  - sin minigráfica ni enlace mientras no exista la página Cartera.
- **«Requiere tu atención»:** fila «n cuentas vencidas», primera y sin botón.
- **Sin el bloque** (API anterior o módulo apagado): la tarjeta y la fila se ocultan.
- **Aviso de cierre:** fila «Deudas iniciales por cobrar (n deudas)». Una API anterior sin `openingDebts` se lee como cero.
- **Con cuatro tarjetas:** una fila desde 1024 px, 2×2 a 768 px y apiladas a 375 px. El monto ocupa todo el ancho de la tarjeta y la minigráfica de «Ventas hoy» se reduce a 80 px, para que «$ 845.000» y «+12% vs ayer» no se partan.

### 21.3 Lo que queda para F2-4

La página Cartera, a la que enlazarán la tarjeta y la fila; la ficha del cliente; el fiado en Vender.

## 22. Fiado en Vender y en el detalle de la venta (F2-4a)

Implementado el 01/12/2026 en la rama `f2-4a`, sobre `main` en `b2286ae` (F2-3 publicada). **Solo frontend:** sin cambios de API, esquema ni migración. Usa las rutas de la sección 20, ya publicadas.

### 22.1 Comportamiento

| Pantalla | Qué hace | API |
| --- | --- | --- |
| Vender, ticket | Botón «Fiado» (cuarto, como en la maqueta) solo si `GET /receivables/settings` responde; si no (API sin fiado), no aparece. Añade una fila con lo que falta, que no es un pago. Exige cliente: aviso con «Buscar o crear cliente», que lleva al buscador del ticket. «Plazo (días)» parte del plazo del negocio y es editable por venta (0 a 365), con «Vence el dd/mm/aaaa» (día de Bogotá + plazo). | — |
| Vender, «Cobrar y entregar» | Envía `payments`, `creditAmount` (la fila de fiado) y `paymentTermDays` en `POST /sales/:id/confirm` con `deliverImmediately`. Resumen: «Venta entregada · $X · Fiado $Y · vence dd/mm/aaaa», con la fecha del servidor (`paymentDueDate`). | 20.2 |
| Vender, «Confirmar, entregar después» | Envía los pagos y `paymentTermDays`, **sin** `creditAmount` (la API lo rechaza sin entrega: la deuda nace al entregar). Resumen: «Por cobrar del pedido $X. Se fía al entregarla…». | 20.2 |
| Aviso de cupo | Ante `409 CREDIT_LIMIT_EXCEEDED`: «Supera su cupo de fiado · Cupo $X, debe hoy $Y, quedaría debiendo $Z», con las cifras del error. «Volver» cierra el aviso sin enviar nada. «Fiar de todas formas» reenvía con `confirmCreditLimit: true`. | 20.1 |
| Detalle, «Cobrar y entregar» | Si la venta trae `payments.creditSalesEnabled`, el fiado puede cubrir el resto: `POST /sales/:id/deliver` con `creditAmount` y, si la venta no tiene cliente, el buscador para vincular uno en ese momento (`customerId`). Muestra el vencimiento con el plazo de la venta, o el del negocio si no tiene. El mismo aviso de cupo. | 20.2 |
| Detalle, venta entregada con fiado | «Fiado $X · vence dd/mm/aaaa» y, pasado el vencimiento, «Vencido» en rojo. «Cambiar vencimiento»: fecha nueva (distinta de la actual) y motivo obligatorio, con `POST /sales/:id/due-date`. | 20.2 |
| Detalle, venta confirmada | «Plazo de pago si se fía: N días» y «Cambiar plazo» (0 a 365), con `PATCH /sales/:id/payment-terms`. | 20.2 |
| Historial | Una venta entregada con fiado muestra «Saldo $X · vence dd/mm/aaaa» y, pasado el vencimiento, «Vencido» en rojo. | — |

- Ningún código de error aparece en crudo: `CREDIT_LIMIT_EXCEEDED`, `CREDIT_AMOUNT_MISMATCH`, `CREDIT_NOT_ENABLED`, `DUE_DATE_UNCHANGED` y `RECEIVABLES_UNAVAILABLE` tienen mensaje propio. `SALE_BALANCE_DUE`, `CUSTOMER_REQUIRED_FOR_CREDIT` e `INVALID_PAYMENT_INPUT` (plazo, fecha o motivo) mencionan el fiado y el plazo.
- Fechas en dd/mm/aaaa con el día de Bogotá.
- En móvil, el ticket y el detalle siguen siendo hojas inferiores.

### 22.2 Idempotencia

- Cada intención conserva su `operationId` en los reintentos, con un `requestId` nuevo en cada envío. Una respuesta perdida después de confirmar no duplica la venta: el servidor repite el recibo.
- «Fiar de todas formas» es otra intención (otro cuerpo, con `confirmCreditLimit`), así que viaja con otra `operationId`. El 409 de cupo no escribe nada, ni siquiera el recibo (20.1): no hay operación anterior que repetir y la nueva clave no puede duplicar nada.

### 22.3 Interpretaciones

1. **«La API indica el fiado encendido».** En Vender es que responda `GET /receivables/settings`: una API anterior a F2-2 no tiene la ruta. En el detalle es `payments.creditSalesEnabled` de la venta.
2. **Cliente para fiar en «Confirmar, entregar después».** También se exige cliente, aunque la deuda nazca al entregar, para que el pedido no quede sin cliente.
3. **Plazo en el detalle.** En «Cobrar y entregar» se muestra, no se edita: `deliver` no acepta `paymentTermDays`. Se cambia antes con «Cambiar plazo».
4. **«Cambiar vencimiento».** Solo se ofrece en ventas entregadas con fiado (saldo y cliente), aunque la API lo admite en cualquier venta entregada con seguimiento.
5. **«Registrar pago» en una venta entregada con saldo** sigue como en F2a-3c (`POST /sales/:id/payments`). Los abonos de Cartera son de F2-4b.
6. **Botones de pago.** En la columna del ticket (22–27 rem) los cuatro van en 2 × 2; en una fila solo desde 28 rem, porque «Transferencia» no cabe.

### 22.4 Pruebas

- `scripts/verify-pos-ui.mjs`, dentro de `npm test`: reglas puras del fiado y de `lib/fiado-ui.mjs`.
- `npm.cmd run test:fiado-browser`, nuevo, contra una API simulada con las reglas de F2-2. Cubre:
  - fiado apagado y fiado total con cliente exigido y plazo;
  - pago mixto y «Confirmar, entregar después» con parte fiada;
  - aviso de cupo con «Volver» y «Fiar de todas formas»;
  - respuesta perdida sin duplicar y móvil a 375 px;
  - en el detalle: cobrar el resto vinculando un cliente, cambiar el vencimiento y cambiar el plazo;
  - Historial con «Vencido».
- `test:sell-browser`: la lectura de `/receivables/settings` (404, fiado apagado) pasa a estar prevista.

## 23. Página Cartera y cuenta del cliente (F2-4b)

Implementada el 01/12/2026 en la rama `f2-4b`, sobre `main` en `851294d` (F2-4a publicada). **Solo frontend:** sin cambios de API, esquema ni migración. Usa las rutas de la sección 20. Diseño: [R8](diseno/README.md#r8--cartera-dashboardcartera-f2-4b).

### 23.1 Qué hace

| Parte | Comportamiento | API |
| --- | --- | --- |
| Menú | «Cartera» en Dinero y en la barra inferior móvil, que ahora tiene una columna por entrada. | — |
| Cifras | Por cobrar (n clientes), Vencido en rojo (n clientes), Cobrado este mes en verde (n abonos) y Saldo a favor (n clientes). | `GET /receivables/summary` |
| Lista | Filtros (Todos, Vencidos · n, Vencen pronto, Al día, Saldo a favor) y búsqueda por nombre o teléfono. Vencidos primero, paginada. Cada cliente con la antigüedad de su deuda más antigua, el saldo, el estado, «Supera cupo», «Abono» y WhatsApp. | `GET /receivables` |
| Cuenta del cliente | Saldo grande, cupo con barra, deudas abiertas, extracto con saldo acumulado (fiado suma en rojo, abono resta en verde), saldo a favor y abonos. | `GET /customers/:id/receivables` |
| Registrar abono | Monto, medio, fecha (hoy por defecto, nunca futura), efectivo recibido opcional y documento («Aplicar a la más antigua» o «Elegir venta o deuda»). «Abonar el total» envía `expectedDebt`. Ante `RECEIPT_EXCEEDS_DEBT`: «El abono supera lo que debe ($X)» con «Abonar el total · $X». Después, «Enviar comprobante por WhatsApp». | `POST /customers/:id/receipts` |
| Anular abono | Con motivo; queda tachado. | `…/receipts/:id/void` |
| Cruzar saldo a favor | Propone lo menor entre el saldo a favor y la deuda; envía `expectedCredit`. | `…/credit/apply` |
| Deuda inicial | Crear (monto, vencimiento, nota), cambiar el vencimiento (motivo y `expectedVersion`) y anular con motivo. | `…/opening-debts`, `…/void`, `…/due-date` |
| Cupo | «Editar cupo»; vacío = sin cupo. | `PATCH /customers/:id` |
| Plazo del negocio | «Plazo de fiado: N días · Cambiar», con `expectedVersion`. | `PUT /receivables/settings` |
| WhatsApp | Manual: `wa.me` con el saldo y la fecha más próxima, o el comprobante del abono. Desde C-7 dice el nombre del negocio y lee el número con el país de «Mi negocio». Sin un número válido, no hay botón. | — |
| Inicio | «Te deben» lleva a Cartera; «n cuentas vencidas · Cobrar» lleva a Cartera filtrada por vencidos. | — |
| Detalle de la venta | En una venta entregada fiada (con seguimiento, cliente y saldo), «Abonar» sustituye a «Registrar pago» y abre el abono de Cartera con esa venta elegida (`?cliente=…&abonar=<venta>`). El nombre del cliente abre su cuenta en Cartera. | — |

Las acciones con dinero usan `useSafeCommand`: una `operationId` por intención, la misma en «Reintentar» y un `requestId` nuevo en cada envío. El cupo y el plazo no mueven dinero y sus cuerpos son estrictos, así que van sin claves.

### 23.2 Un pago de venta en una venta entregada y fiada (comprobado en el código)

`POST /sales/:id/payments` (`sale-money.service.ts`, `advance`) **lo acepta**:
- en una venta `DELIVERED` con saldo mayor que 0 registra un `PAYMENT` (o un `CREDIT_USE`) en el libro de la venta, nunca por encima del saldo;
- no crea un abono (`customer_receipts`) ni pasa por el reparto «más antigua primero»;
- reduce la deuda igual, pero no cuenta en «Cobrado este mes» ni sale como abono anulable en Cartera; en el extracto aparece como «Pago en la venta»;
- la regla venía de F2a-3c, para reparar saldos que dejó una anulación simple.

Por eso la interfaz deja una sola forma de cobrar una deuda: en una venta fiada, «Abonar» (Cartera). «Registrar pago» queda para una venta entregada **sin cliente** con saldo (el caso de F2a) y para los anticipos de una venta confirmada. La API no cambió: un cliente que llame a la ruta directamente todavía puede registrar ese pago. Restringirlo sería un cambio de API para otra fase.

### 23.3 Diferencias con la maqueta

| Maqueta | Implementado | Por qué |
| --- | --- | --- |
| Pestaña «Debo» | Oculta; solo «Me deben» | Proveedores es F2c. |
| «Recordar por WhatsApp» | Abre `wa.me` con el mensaje escrito; el dueño lo envía | Los recordatorios programados son de F3. |
| Minigráficas y «↑ 18 %» en las cifras | Sin minigráfica ni variación | La API no da series ni el mes anterior de Cartera. |
| «Vencido · hasta 45 días» en la cifra | «n clientes» | El resumen no trae los días de la deuda más antigua. |
| Contadores en todos los chips | Solo «Vencidos · n» | El resumen solo trae el número de clientes vencidos. |
| Insignia «Deuda inicial» en la fila | No | La lista no trae el tipo de los documentos; se ve en la cuenta del cliente. |
| «Venta 0118 · fiado el 20 oct» | «n deudas · la más antigua venció el dd/mm/aaaa» | Mismo dato, la antigüedad, con fechas en dd/mm/aaaa. |
| Icono de WhatsApp | Burbuja de mensaje (lucide) | No hay logotipos de marca en el sistema de iconos. |
| Pie «Tu negocio está seguro…» | No | No forma parte de la página. |

### 23.4 Interpretaciones

1. **«Registrar abono» de la cabecera** abre el abono del cliente abierto. Sin cliente, pide elegirlo en la lista y lleva el foco al buscador.
2. **El documento elegido** puede ser una venta o una deuda inicial («Elegir venta o deuda»).
3. **«Abonar el total»** está también antes de enviar, no solo tras el 409, y siempre envía `expectedDebt`.
4. **WhatsApp:** solo celulares colombianos (10 dígitos que empiezan por 3, con o sin 57). Los fijos y los números incompletos no tienen botón.
5. **«Cobrar» en Inicio.** La fila «n cuentas vencidas» lleva el texto de acción «Cobrar», como en la maqueta de Inicio.
6. **La cuenta de un cliente archivado** no permite crear deudas iniciales (regla de la API). Sí permite abonar, cruzar y cambiar vencimientos.

### 23.5 Pendiente

- Anular un cruce de saldo a favor hecho sobre una deuda inicial: no tiene ruta.
- «Debo» (F2c), los recordatorios programados (F3), exportar y la página de Ajustes, adonde irá el plazo del negocio.

**F2-4c (02/12/2026, rama `f2-4c`, solo frontend, misma API):** una búsqueda sin resultados en Cartera (filtro «Todos») ofrece «Otros clientes» (`GET /customers?status=active&q=`) y, sin coincidencias, «Crear cliente» (`POST /customers`), para abrir su cuenta en $ 0 y definir el cupo o registrar una deuda inicial; «Registrar abono» sigue solo para clientes con deuda (con $ 0 avisa «no te debe nada»); la fila de la lista ya no monta el nombre sobre el monto con el panel abierto (consulta de contenedor, nombre en dos líneas como máximo), y Inicio gana la acción rápida «Registrar abono» (`/dashboard/cartera?abonar=elegir`, solo con Cartera en el menú y el bloque `receivables` del resumen).

## 24. Servicio técnico en Ventas y Cartera (F4-5, rama `f4-5`)

- Una venta puede tener una línea **sin artículo** que cobra una orden de servicio (`serviceOrderId`). Nace entregada y `TRACKED`, con los mismos pagos, fiado, cupo y devoluciones.
- El anticipo de una orden es un movimiento `SERVICE_ADVANCE` del saldo a favor. Mientras la orden está abierta, `creditReserved` lo separa: no se cruza, no se usa en otra venta y no se devuelve.
- La devolución de esa línea es siempre completa y no revendible: no mueve existencias y su costo se queda.
- Desde F4-6, la venta puede llevar además líneas de los productos cobrados en la orden (`serviceCostId`). Son líneas normales, con su costo, rebaja y garantía, pero **no descuentan existencias al vender**: salieron al agregarse a la orden. Se devuelven por cantidad, aparte de la reparación.
- Bloqueos: cuenta → cliente → venta → orden de servicio, como en `Agents.md`.

Detalle: [contrato de Servicio técnico, 21](service-contract.md#21-f4-5-entregar-y-cobrar).
