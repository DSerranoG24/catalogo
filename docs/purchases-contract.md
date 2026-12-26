# Contrato de Compras y proveedores (F2c) — v1

Estado: **aprobado por el dueño** (22/12/2026), con las opciones 1A, 2A y 3A de la [sección 13](#13-preguntas-para-el-dueño) y las propuestas de la [sección 3.4](#34-lo-que-choca-con-las-decisiones). F2c-0 lo escribió el 21/12/2026. F2c-1 (esquema) está **aplicada en producción y publicada** (22/12/2026, [runbook](despliegue-f2c-1.md)); lo que decidió la implementación está en la [sección 15](#15-f2c-1-el-esquema). F2c-2 (API de proveedores y compras de contado, sin migración) está **publicada** (22/12/2026): [sección 16](#16-f2c-2-la-api-de-proveedores-y-compras-de-contado). F2c-3 (pantallas de Proveedores y Compras) está **publicada** el 22/12/2026, sin migración: [sección 17](#17-f2c-3-pantallas-de-proveedores-y-compras). F2c-4 (compras fiadas, abonos y «Lo que debo») está **publicada** el 23/12/2026, sin migración: [sección 18](#18-f2c-4-compras-fiadas-abonos-y-lo-que-debo). F2c-5 (anular compras y deudas iniciales, sin migración) está **publicada** el 23/12/2026: [sección 19](#19-f2c-5-anular-compras-y-deudas-iniciales). F2c-2b (toda entrada con costo promedia, con la migración `20261223100000_entry_average_cost` aplicada por el dueño) está **publicada** el 23/12/2026: [sección 20](#20-f2c-2b-toda-entrada-con-costo-promedia). F2c-5b (volver a registrar el IMEI de una compra anulada, con la migración `20261223200000_release_voided_identity` aplicada por el dueño) está **publicada** el 23/12/2026: [sección 21](#21-f2c-5b-el-imei-de-una-compra-anulada-se-puede-volver-a-registrar). F2c-6 (Compras en Inicio, sin migración) está **publicada** el 23/12/2026: [sección 22](#22-f2c-6-compras-en-inicio). **F2c-7** (devoluciones al proveedor, saldo a favor y costo por equipo) está **publicada** el 23/12/2026, con su migración aplicada en producción por el dueño: [sección 23](#23-f2c-7-devoluciones-al-proveedor-saldo-a-favor-y-costo-por-equipo). Con ella el módulo queda **cerrado**; los pendientes están en 23.9.

Depende de:
- `docs/inventory-v2-contract.md`: libro de movimientos, cubos, unidades con IMEI, Repuestos e importación.
- `docs/sales-contract.md`: costo copiado a cada línea.
- `docs/sales-payments-cartera-contract.md`: modelo de deuda derivada, abonos y reversos.
- `docs/expenses-contract.md`: Gastos.
- `docs/dashboard-summary.md`: utilidad de R2b.
- `docs/s-1-diagnostico.md`: privacidad.

## 1. Propósito

Registrar lo que el dueño compra a sus proveedores, de contado, fiado o una parte y otra:
- Las existencias entran con su **costo real**, que incluye el flete.
- El costo de la variante pasa a ser el **promedio ponderado**.
- Lo fiado queda en **«Lo que debo»**, con saldo por proveedor y abonos.

La compra es **inversión**: no es un gasto ni resta de la utilidad.

Sirve para cualquier negocio que compre mercancía para revender. Lo único propio de celulares es lo que ya existe: los equipos por IMEI.

## 2. Decisiones del dueño

| # | Decisión |
|---|---|
| D1 | **Costo promedio ponderado.** Al entrar unidades con otro costo: (stock actual × costo actual + cantidad × costo nuevo) ÷ (stock actual + cantidad). Si el stock actual es 0 o negativo, el costo es el nuevo. En pesos enteros (`BigInt`). |
| D2 | **El flete se reparte en el costo** de las líneas, en proporción al valor de cada una (cantidad × costo). El residuo del redondeo va a la última línea, para que el total cuadre exacto. |
| D3 | **Proveedores** con nombre, teléfono, nota y activo/inactivo. Relación **proveedor ↔ variante** con el último costo de cada uno: «a quién le compro esto y a cuánto». |
| D4 | **Pago:** de contado, a crédito o una parte y otra. Lo fiado va a «Lo que debo», con saldo por proveedor y abonos. |
| D5 | **Compras = inversión.** No entran en Gastos ni restan de la utilidad (ventas − costo de lo vendido − gastos). Inicio puede mostrar «Invertido en mercancía» del periodo, por separado. |
| D6 | **Para cualquier negocio.** Nada específico de celulares, salvo lo que ya existe, como el IMEI. |

**Respuestas a la sección 13** (22/12/2026, las tres recomendadas):

| # | Decisión |
|---|---|
| 1A | Una compra solo se anula si lo comprado sigue en existencias (regla 6.5). |
| 2A | Toda entrada de unidades con costo promedia; editar el costo en la ficha lo reemplaza. Implementada en F2c-2b (sección 20). |
| 3A | Cada celular vendido usa su propio costo. Ese cambio en Ventas va al final de F2c; mientras tanto, se usa el promedio. |

También aprobó las propuestas de los choques C1 a C8 (sección 3.4): pedir el precio al comprar algo vendible que no lo tenga, añadir el costo a los movimientos, el orden de bloqueos, la huella compatible con las copias anteriores y el aviso de deuda con proveedores al cerrar la cuenta.

## 3. Diagnóstico de lo actual (21/12/2026, `main` en `bc8bd23`)

### 3.1 Dónde vive el costo

El costo de una variante es **uno solo**: `item_commercial_terms.referenceUnitCost`. Es opcional y está en la misma fila que el precio de venta, que es obligatorio. No hay historial: el trigger `inventory_terms_version` solo sube la versión.

**Quién lo cambia hoy:**

| Camino | Qué hace con el costo |
|---|---|
| Ficha («Editar precio, costo o mínimo», `PATCH /variants/:id`, `POST /inventory/prices`) | Lo **reemplaza** por lo que escribe el dueño. |
| Alta rápida (I-8b, `POST /inventory/products/quick`) | Fija el costo de la variante nueva. El stock inicial (motivo «Alta inicial») usa ese costo, guardado **solo en el recibo**. Es obligatorio si hay stock inicial (I-8c). |
| Importación de Excel (I-11) | La columna Costo **reemplaza** el costo. Con existencias, el costo es obligatorio: el de la fila o el que ya tenía. La entrada no guarda costo. |
| Entrada de repuestos (F4-3, `POST /variants/:id/part-entries`) | Pide `unitCost` y lo deja como costo de la variante: **el último**, no un promedio. Si la variante no tenía precio, crea la ficha con `unitSalePrice = 0`. |
| Entrada manual (ajuste de stock) | No pide ni guarda costo. |
| Equipos por IMEI (I-5a, `POST /variants/:id/units`) | Cada equipo guarda su `purchaseCost`, opcional. El costo de la variante **no cambia**. |

**Quién lo lee:**
- **Venta:** cada `SaleLine` copia `referenceUnitCost` al confirmar (`unitCost`, sin costo si es nulo). La utilidad de R2b (`profit.ts`, `dashboard-summary.repository.ts`) suma `SaleLine.unitCost × cantidad`, menos lo devuelto revendible.
- **Equipos:** `sale_line_units` copia el `purchaseCost` de cada equipo, pero **la utilidad no lo usa**: toma el costo de referencia de la línea.
- **Bajas (I-4):** valoran la pérdida con el costo del equipo o, si no tiene, con el de referencia, y la copian en el movimiento (`lossUnitCost`, `lossTotal`).
- **Resumen de Inventario:** «Valor a costo» = Σ stock disponible × costo de referencia.

**El libro de movimientos** (`inventory_movements`) no tiene `ownerId`: el dueño se sabe por la variante.
- Tampoco guarda el costo de una entrada. Ya estaba anotado como deuda para F2c en `docs/estado.md`, decisión del 09/12/2026.
- Los orígenes posibles (CHECK) son `MANUAL`, `INVENTORY_BATCH`, `SALE`, `WARRANTY` y `SERVICE_ORDER`.
- El stock nunca es negativo (`CHECK stock >= 0`, también en los cubos), así que el caso «stock negativo» de D1 no se da: queda como «stock 0».

### 3.2 Proveedores hoy

No hay entidad proveedor. Hay tres textos libres que no se enlazan entre sí:
- `expenses.supplierName`: el proveedor de un gasto.
- `inventory_movements.supplierName` y `supplierNote`: «Enviar al proveedor» de I-4, con la nota de que se enlazará en F2c.
- El nombre del colega en Servicio técnico (F4).

### 3.3 Gastos que pueden ser compras

Gastos no ofrece una categoría de compras: sus categorías sembradas son arriendo, servicios, internet, transporte, publicidad, mantenimiento, papelería, comisiones, impuestos, nómina y «Otros gastos». Además, el formulario avisa: «Las compras de mercancía se registran como entrada de inventario, no como gasto».

Aun así, el dueño pudo registrarlas, sobre todo en «Otros gastos» o «Papelería e insumos».
- **En local** (bases de prueba, datos sintéticos) no hay ninguno: la única cuenta con gastos tiene 20.005 en «Arriendo» y 1 en «Servicios públicos».
- **En producción** (consulta del [anexo A](#anexo-a-consulta-de-solo-lectura-sobre-gastos), ejecutada por el dueño, 22/12/2026): 4 categorías y 7 gastos. Ninguno parece mercancía y ninguno tiene proveedor. **No hay nada que reclasificar.**
- F2c **no mueve** esos gastos a Compras, porque no tienen existencias ni costo por variante. Si son muchos, el dueño decide si los anula y los registra como compras.

### 3.4 Lo que choca con las decisiones

| # | Choque | Propuesta |
|---|---|---|
| C1 | **El costo necesita un precio.** La ficha comercial exige precio de venta. Una variante sin precio no tiene ficha, así que no puede guardar costo. La entrada de repuestos lo resuelve con precio 0, pero en un producto vendible eso lo dejaría en Vender y en la tienda a $0. | Una compra de una variante **vendible** sin precio pide el precio de venta en la misma línea. Los repuestos siguen como hoy (precio 0, nunca se venden). Regla 6.7. |
| C2 | **La importación, la entrada de repuestos y la ficha reemplazan el costo** en vez de promediarlo. Con D1 conviven dos reglas. | Pregunta 2. Resuelto en F2c-2b (sección 20). |
| C3 | **El libro no guarda el costo de la entrada.** Sin él no se puede anular una compra ni explicar un promedio. | Columnas nuevas en `inventory_movements` (sección 4.8), como pedía la deuda del 09/12/2026. |
| C4 | **Equipos:** la utilidad usa el costo de referencia de la línea, no el de cada equipo. Con D1, un equipo comprado a $500.000 y otro a $700.000 cuentan ambos $600.000 al venderse. | Pregunta 3. |
| C5 | **Orden de bloqueo:** no incluye proveedor ni compra. | Se añaden entre la orden de servicio y los gastos (sección 8). Hay que actualizar `Agents.md` en F2c-1. |
| C6 | **La huella de la copia (B-1):** sus cifras fijas no incluyen compras. Añadir claves nuevas haría fallar `verificar` con copias anteriores (`compareFingerprints` marca «(falta)»). | Las claves nuevas son opcionales si la huella guardada no las tiene. Las filas de cada tabla ya entran solas (`filas`). Sección 9.6. |
| C7 | **El cierre de cuenta no bloquea por gastos** («F2 revisará esa regla»). Ahora habría deudas con terceros. | No bloquea, pero avisa del saldo con proveedores. Sección 9.5. |
| C8 | **Base del promedio:** D1 dice «stock actual», pero una variante tiene tres cubos (disponible, averiado, en proveedor) con el mismo costo de referencia. | Stock actual = los tres cubos. Lo averiado y lo que está en el proveedor también se valoran a ese costo (las bajas de I-4 lo usan). Regla 6.1. |

## 4. Entidades

Todas llevan `ownerId`, `@@unique([id, ownerId])` y llaves foráneas compuestas `(x, ownerId)`, como Cartera y Servicio técnico.
- **Importes:** `BigInt` COP, nunca negativos salvo donde se diga.
- **Fechas de negocio:** `@db.Date` de Bogotá; los instantes, `timestamptz`.

### 4.1 Proveedor (`suppliers`)
- `name` (2 a 120, sin espacios dobles), `normalizedKey` (como las categorías de Gastos), único por dueño.
- `phone?` (7 a 20, formato de Clientes), `note?` (≤ 300).
- `active` (por defecto `true`), `version` y fechas.
- **No se borra si tiene compras, abonos o deuda inicial**; se inactiva. Sin historial, sí se puede borrar.
- Un proveedor inactivo no se ofrece en compras nuevas, pero sigue en «Lo que debo» y recibe abonos (6.10).

### 4.2 Proveedor ↔ variante (`supplier_items`)
- PK `(ownerId, supplierId, itemId)`. Llaves foráneas a `suppliers (id, ownerId)` y `inventory_items (id, userId)`.
- `createdAt` y `source` (`PURCHASE` o `MANUAL`). Se crea sola con la primera compra; el dueño también puede crearla o quitarla a mano: «este proveedor también lo vende».
- **El último costo no se guarda aquí.** Se **deriva** de la línea de compra vigente más reciente de ese proveedor y esa variante. Así hay una sola fuente del dinero y una anulación lo corrige sola. Índice `(ownerId, itemId, supplierId, purchasedOn DESC)` en las líneas.
- La ficha de la variante muestra «Proveedores»: nombre, último costo (con y sin flete), fecha y cuántas veces se compró. Sin compras, «Sin compras aún».

### 4.3 Compra (`purchases`)
- `number`: consecutivo por cuenta (`CP-0001`), como `OS-0001`.
- `supplierId` (obligatorio) y `supplierNameSnapshot`.
- `purchasedOn`: fecha de Bogotá, hoy por defecto, nunca futura, como mucho 5 años atrás (como Gastos).
- `invoiceReference?` (≤ 60: número de factura o remisión) y `note?` (≤ 300).
- `subtotal` (Σ valor de las líneas), `freight` (≥ 0) y `total` (subtotal + flete). Los calcula el servidor.
- **Pago al registrar:**
  - `paidAmount` (0 ≤ pagado ≤ total), `paidMethod?` (obligatorio si pagado > 0) y `paidMethodNote?`;
  - `creditAmount` = total − pagado: es lo fiado;
  - `dueDate?`: solo con crédito, igual o posterior a `purchasedOn`.
- `status`: `REGISTERED` o `VOIDED`. Con `VOIDED` van `voidedAt`, `voidReason` (3 a 300) y `voidOperationId`.
- `operationId`, `version`, `createdAt` y `actorUserId`.
- CHECK: `total = subtotal + freight`, `creditAmount = total − paidAmount`, `paidAmount BETWEEN 0 AND total`, `dueDate` solo con `creditAmount > 0`.
- **Inmutable** por trigger: después de insertar, solo pasa de `REGISTERED` a `VOIDED` (con sus tres campos) y sube `version`.

### 4.4 Línea de compra (`purchase_lines`)
- `purchaseId`, `ownerId`, `position` (0…) e `itemId`. La variante es del dueño y no está archivada al registrar.
- `itemNameSnapshot` y `skuSnapshot`.
- `quantity` (1 a 100.000), `unitCost` (costo del proveedor sin flete, ≥ 0) y `lineValue` = cantidad × costo.
- `freightShare` (6.2) y `landedTotal` = valor + flete: lo que cuesta de verdad la línea.
- Para auditar el promedio, que no se vuelve a calcular: `stockBefore` (los tres cubos), `costBefore?` y `costAfter`.
- `newSalePrice?`: el precio de venta escrito en la compra (C1).
- Máximo 200 líneas por compra y una por variante: la misma variante dos veces se rechaza con `DUPLICATE_ITEM`.

### 4.5 Equipos de una línea (`purchase_line_units`)
Solo en variantes de referencias `UNIT`:
- `lineId` y `unitId`, con FK a `inventory_units (id, ownerId)`, única.
- `landedUnitCost`: el costo con flete de ese equipo (6.3).
- El equipo se crea con el motor de I-5a. Su `purchaseCost` es `landedUnitCost`.

### 4.6 Abono a proveedor (`supplier_payments`)
**Libro de solo inserción**, como `customer_receipts` y `sale_payment_entries`:
- `supplierId`, `amount` (> 0), `method` (`SalePaymentMethod`), `methodNote?` y `reference?` (≤ 100).
- `paidOn`: fecha de Bogotá, nunca futura.
- `targetPurchaseId?` o `targetOpeningDebtId?`: opcionales, para elegir qué se paga.
- `operationId` y `createdAt`.
- Para revertir: `reversesPaymentId?` (único) y `reason?`. Un reverso tiene el mismo monto y anula todas sus partes.

**Partes del abono** (`supplier_payment_allocations`): `paymentId`, `purchaseId?` u `openingDebtId?` (exactamente uno) y `amount`.
- Un reverso inserta las partes con signo contrario.
- CHECK: las partes de un abono suman su monto.

### 4.7 Deuda inicial con un proveedor (`supplier_opening_debts`)
Lo que ya se debía antes de usar la app, como `customer_opening_debts`:
- `amount`, `dueDate?` y `note?`.
- `status`: `ACTIVE` o `VOIDED`, con motivo.
- Se paga con abonos.

### 4.8 Cambios en tablas existentes (aditivos)
**`inventory_movements`:**
- `unitCost BigInt?` y `costTotal BigInt?`: el costo de una entrada.
- `purchaseId?` y `purchaseLineId?`, con FK compuesta `(purchaseLineId, purchaseId)`.
- El CHECK de origen añade `PURCHASE`, que exige compra y línea. Los demás orígenes no las llevan.

**Deuda del 09/12/2026:** el alta inicial (I-8b), la entrada de repuestos y la importación con entrada también guardan `unitCost`, desde F2c-2. La entrada manual, solo si el dueño escribe un costo (pregunta 2).

**`inventory_units.purchaseCost`:** sin cambios. Lo escribe la compra.

### 4.9 Idempotencia (`purchase_operations`)
- PK `(ownerId, operationId)`, `requestId` único por dueño, `kind`, `resourceId` y `requestHash` (SHA-256 sin `requestId`), igual que `sale_money_operations`.
- El recibo guarda **solo identificadores, estados y cantidades**: nunca nombres, teléfonos, notas ni referencias (regla de S-2).

### 4.10 Saldo derivado (no se guarda)
- **Deuda de una compra** = `creditAmount` − Σ partes de abono netas. Es 0 si la compra está `VOIDED`, porque solo se anula sin abonos (6.5).
- **Deuda de un proveedor** = Σ deudas de sus compras + Σ deudas iniciales activas − sus partes.
- **«Lo que debo»** = Σ proveedores con deuda > 0.

Invariante, comprobado en las pruebas: ninguna deuda es negativa y cada abono suma sus partes.

## 5. Estados y transiciones

**Sin borrador en el servidor.** La compra se arma en el panel y se registra de una vez, en una sola transacción.
- El borrador vive en el navegador: `sessionStorage`, nunca el JWT, y se borra al registrar o descartar.
- **Pro:** nada a medias en la base, sin estados que limpiar y sin bloqueos largos.
- **Contra:** si cambias de equipo, pierdes lo que no registraste. Basta para compras de 1 a 50 líneas. Un borrador compartido iría en una fase posterior.

| De | Acción | A | Efecto |
|---|---|---|---|
| — | Registrar | `REGISTERED` | Entradas `IN` (origen `PURCHASE`) con su costo, nuevo costo promedio, equipos con IMEI, proveedor ↔ variante y, si hay crédito, deuda. |
| `REGISTERED` | Anular | `VOIDED` | Salidas compensatorias y costo según la pregunta 1. Solo sin abonos aplicados (6.5). |
| `VOIDED` | — | — | Final. Para rehacerla se registra otra. |

Una compra **no se edita**. Para corregir una cantidad, un costo o el proveedor, se anula y se registra otra; el panel ofrece «Anular y copiar en una nueva».

**Abonos:** `registrado` → `revertido`, por inserción. Nunca se borran.

## 6. Reglas

### 6.1 Costo promedio ponderado (D1)
Por cada línea, con la variante bloqueada:
- `S` = stock + averiado + en proveedor (C8). Si es `UNIT`, son los equipos `AVAILABLE`, `RESERVED`, `DAMAGED`, `IN_REPAIR` y `AT_SUPPLIER`.
- `C` = costo de referencia actual (`referenceUnitCost`).
- `q` = cantidad de la línea y `T` = `landedTotal`: valor de la línea más su parte del flete.

Cálculo del costo nuevo:
- Si `S = 0` o `C` es nulo: costo nuevo = `redondear(T / q)`.
- Si no: costo nuevo = `redondear((S × C + T) / (S + q))`.

El promedio usa `T` y no un costo unitario ya redondeado, así no se redondea dos veces.

**Redondeo:** al peso más cercano y la mitad hacia arriba, con `BigInt` positivo: `(n + d / 2) / d` en división entera. Ejemplos:
- 10 a $9.000 y entran 5 a $9.500 → (90.000 + 47.500) ÷ 15 = 9.166,67 → **$9.167**.
- Stock 0 → costo $9.500.
- 3 unidades por $10.000 en total → $3.333.

Una variante con costo nulo y stock > 0 toma el costo de la compra: no se puede promediar contra un costo desconocido. Lo dice la vista previa: «No tenía costo: queda en $9.500».

**Efecto:**
- El costo nuevo se escribe en `item_commercial_terms.referenceUnitCost` y sube su `version`. Una edición abierta en otro lado recibe `VERSION_CONFLICT`, como hoy.
- Las ventas ya confirmadas **no cambian**: guardaron su costo.
- La línea guarda `costBefore` y `costAfter`.

### 6.2 Reparto del flete (D2)
Con `V` = Σ `lineValue` y `F` = flete:
- Si `F = 0`, todas las partes son 0.
- Si `V > 0`, cada línea menos la última recibe `floor(F × lineValue / V)`; la última, `F − Σ anteriores`. Siempre cuadra exacto.
- Si `V = 0` (todo regalado), el flete se reparte por **cantidad**, con la misma regla de la última línea.

«La última» es la de mayor `position`, el orden en que el dueño las escribió. Si esa línea vale $0, recibe el residuo igual; puede ser de pocos pesos.

**Ejemplo:** flete $10.000 entre $60.000 y $40.000 → $6.000 y $4.000. Entre $33.333, $33.333 y $33.334 → $3.333, $3.333 y $3.334.

### 6.3 Equipos con IMEI
- Una línea de una variante `UNIT` lleva `units[]` (IMEI 1, IMEI 2, serial, condición y nota), con tantos equipos como la cantidad. Valen las reglas de I-5a: Luhn avisa, un IMEI repetido se rechaza y tope de 100.
- **Costo de cada equipo** = `floor(landedTotal / q)`; el último de la línea lleva el residuo. Ejemplo: 3 equipos por $1.000.000 → $333.333, $333.333 y $333.334.
- Es el `purchaseCost` del equipo. El costo de la variante se promedia igual (6.1), con `S` contando equipos.
- Cada equipo tiene su movimiento `IN` de 1, con `unitId` y `unitCost`.

### 6.4 Pago y crédito (D4)
- **Contado:** `paidAmount = total`, con medio de pago.
- **Crédito:** `paidAmount = 0`, con vencimiento opcional.
- **Mixto:** 0 < pagado < total.

Comprobaciones:
- El servidor recalcula el total. Si el panel envía `expectedTotal` y no coincide, responde `TOTAL_CHANGED` sin registrar nada.
- `paidAmount > total` → `PAYMENT_EXCEEDS_TOTAL`.
- Con crédito y el proveedor inactivo → `SUPPLIER_INACTIVE`: no se le compra a un inactivo (6.10).

El pago al registrar **no** es un abono: es parte de la compra y no pasa por `supplier_payments`, así que el contado no llena el libro de abonos. «Pagado a proveedores» de un periodo = Σ `paidAmount` de las compras + Σ abonos netos.

### 6.5 Anular una compra
Comprobaciones previas:
- Pide motivo (3 a 300) y `expectedVersion`.
- **Sin abonos aplicados.** Si la compra tiene partes de abono netas > 0 → `PURCHASE_HAS_PAYMENTS`: primero se revierten esos abonos. Así no hace falta un «saldo a favor con el proveedor» en v1.
- El pago de contado incluido en la compra se da por devuelto: el panel lo dice («El pago de $X de esta compra deja de contar»).

**Existencias:** por cada línea, una salida `OUT` compensatoria, con origen `PURCHASE` y la misma compra y línea. Si es `UNIT`, cada equipo de la línea debe seguir `AVAILABLE` y pasa a `WRITTEN_OFF` con el evento `PURCHASE_VOIDED`.

**Si ya se vendieron unidades o equipos de esa compra:** lo decide la **pregunta 1**. La recomendación es la opción A: solo se anula si lo comprado sigue en existencias.

**Costo al anular.** Recomendado, con la opción A:
- Se deshace el promedio con `redondear((S × C − T) / (S − q))`, donde `S` y `C` son los de ese momento.
- Si `S − q = 0`, el costo vuelve a `costBefore` de la línea.
- Si el resultado sería negativo, porque hubo otras compras o ediciones con otros costos, se deja el costo actual y la anulación lo avisa.
- La línea anulada guarda el costo resultante.

`supplier_items` no cambia. El último costo se deriva otra vez y salta a la compra anterior.

Cómo quedó al implementarse, con los casos que esta regla no cubría: [sección 19](#19-f2c-5-anular-compras-y-deudas-iniciales).

### 6.6 Abonos
- Por defecto se aplica a la deuda más antigua de ese proveedor: vencimiento ascendente, luego `purchasedOn` y luego número, igual que Cartera. Se puede elegir una compra o una deuda inicial.
- **Un abono mayor que la deuda se rechaza:** `PAYMENT_EXCEEDS_DEBT`, con la deuda en la respuesta, igual que `RECEIPT_EXCEEDS_DEBT` en Cartera. No hay saldo a favor con proveedores en v1. Con `expectedDebt` distinto de la deuda real → `BALANCE_CHANGED`.
- **Revertir un abono:** inserta el reverso y sus partes contrarias, con motivo, en una sola transacción. Un abono revertido no se vuelve a revertir: `ALREADY_REVERSED`.

### 6.7 Productos nuevos y variantes sin precio (C1)
- **Producto nuevo desde la compra:** «Crear producto» abre el alta rápida de I-8b/I-9 (con stock inicial 0) y la variante creada se añade a la compra. Son dos operaciones con su idempotencia. Si la compra no se registra, el producto queda creado sin stock y se ve en Inventario, igual que hoy con un alta sin stock. No se duplica el motor de alta.
- **Variante vendible sin precio:** la línea exige `newSalePrice`. La compra crea la ficha con ese precio y el costo del promedio. Si falta → `PRICE_REQUIRED`, con las líneas afectadas.
- **Repuesto sin precio** (`internalUse`): como la entrada de repuestos de hoy, precio 0, que nunca se vende.
- `newSalePrice` en una variante que ya tiene precio → `PRICE_ALREADY_SET`: el precio se cambia en la ficha, no en una compra.

### 6.8 Referencias por servicio, archivadas o de otra sección
- Una variante archivada (I-12) o de un producto archivado → `VARIANT_ARCHIVED`.
- Los repuestos sí se compran: Compras sustituye a la «Entrada con costo» de Repuestos (ver la pregunta 2).
- No existen variantes de tipo servicio (F4, D12).

### 6.9 Devoluciones al proveedor
**Hecho en F2c-7** ([sección 23](#23-f2c-7-devoluciones-al-proveedor-saldo-a-favor-y-costo-por-equipo)). Lo que ya existía cubría lo urgente:
- «Enviar al proveedor», «Vuelve del proveedor» y «Baja desde el proveedor» de I-4 mueven las existencias averiadas.
- Anular corrige una compra errada.

Una devolución con dinero necesita cosas que v1 no tiene: una nota de crédito que reduzca la deuda, o que devuelva dinero si era de contado, y la reversión parcial del costo. Por eso va en una fase propia, cuando el uso real diga si hace falta. Más adelante (no se hizo en F2c-6), «Enviar al proveedor» de I-4 podrá elegir un proveedor registrado en lugar de texto libre.

### 6.10 Proveedor inactivo con deuda
- Se puede inactivar con deuda. El panel avisa: «Le debes $X; seguirá en Lo que debo».
- **Inactivo:**
  - no aparece al registrar una compra nueva (`SUPPLIER_INACTIVE`);
  - sí recibe abonos y deudas iniciales, y se ve en «Lo que debo» y en el historial;
  - se puede reactivar.
- Para borrarlo, debe estar sin compras, abonos ni deudas iniciales. Si tiene alguno → `SUPPLIER_HAS_HISTORY`.

### 6.11 Fechas y periodos
- `purchasedOn` es el día de negocio de Bogotá, elegido por el dueño. Las cifras por periodo usan `purchasedOn`, y una compra anulada no cuenta en ningún periodo (decisión de F2c-6, [22.1](#221-definiciones); la primera versión la restaba el día de la anulación).
- Las entradas al libro usan `createdAt`, como siempre. El libro dice cuándo se registró; la compra, de qué día es.

## 7. Integración

### 7.1 Inventario
- **Movimientos:** origen `PURCHASE` (sección 4.8). La ficha → Existencias → Historial dice «Compra CP-0012 · Proveedor X · $9.500 c/u», y la anulación, «Anulación de CP-0012».
- **«Valor a costo»** sigue con el costo de referencia, que ahora es el promedio.
- **Ficha de la variante:** pestaña o sección «Proveedores» (4.2) y el botón «Registrar compra», que abre Compras con la variante elegida.
- **Repuestos:** se compran igual. Lo que pase con «Entrada con costo» depende de la pregunta 2.

### 7.2 Importación de Excel (I-11)
Sigue sirviendo para cargas **sin proveedor**: inventario inicial o un conteo.
- **No crea compras ni deuda.** Su columna Costo depende de la pregunta 2.
- Las entradas por Excel guardan `unitCost` en el movimiento desde F2c-2 (deuda del 09/12/2026).
- Un aviso en la vista previa recuerda que, si hay proveedor, se usa Compras, porque el Excel no registra deuda ni proveedor.

### 7.3 Inicio y utilidad (R2b)
- **La utilidad no cambia** (D5): ventas − costo de lo vendido − gastos. `profit.ts` y `dashboard-summary.ts` no suman compras. Cambia, indirectamente, el costo que copian las ventas nuevas, que ahora es el promedio.
- **Nuevas cifras del periodo elegido en Inicio**, en una tarjeta aparte. No suman ni restan de la utilidad:
  - «Invertido en mercancía»: Σ `total` de las compras registradas con `purchasedOn` en el periodo, sin las anuladas (6.11). Incluye el flete.
  - «Pagado a proveedores»: lo pagado al registrar más los abonos netos con `paidOn` en el periodo.
- «Lo que debo» va en Inicio como total y enlace, igual que «Te deben».
- La API antigua no conoce esos campos y el panel nuevo los oculta si no llegan; el panel antiguo los ignora. Así se mantiene la compatibilidad en ambos sentidos.

### 7.4 Gastos
- Las compras **nunca** crean gastos y Gastos no mueve existencias (decisión 19 de Gastos).
- El aviso del formulario de Gastos pasa a enlazar: «Las compras de mercancía se registran en Compras».
- **Flete:** va en la compra (D2). Si el dueño también lo registra como gasto, se cuenta dos veces; el panel de Compras lo recuerda junto al campo Flete.
- Un **servicio** que factura el proveedor (por ejemplo, una reparación del colega) no es mercancía: sigue siendo un costo de la orden de servicio o un gasto.

### 7.5 Ventas, garantías y servicio técnico
- **Ventas:** desde F2c-7, un equipo con IMEI copia a la venta su propio costo (3A, sección 23.5).
- **Garantía del proveedor** (pendiente desde I-6): queda fuera de v1, junto a las devoluciones (6.9).
- **Colega de Servicio técnico:** sigue en texto libre. Más adelante podrá elegirse entre los proveedores.

## 8. Concurrencia, idempotencia y bloqueos

Toda escritura de Compras (registrar, anular, abonar, revertir y deuda inicial) va en **una sola transacción**, en este orden. Amplía el de `Agents.md`:
1. `lockAccountForMoney(tx, ownerId)`.
2. Para registrar con equipos, `inventory-identity-v1`, el mismo de I-5a.
3. Recibo de idempotencia (`purchase_operations`).
4. Filas `FOR UPDATE`, por tipo y luego por `id`: … orden de servicio → **proveedor → compra → deuda inicial del proveedor** → gastos → lote → artículos de inventario (todas las variantes de la compra, por `id`) → unidades con IMEI.

F2c-1 actualizó `Agents.md` y la sección 15.A del contrato de pagos con esta posición. `test:account-lock-postgres` lo ensaya con dos compras, una venta, un movimiento y el cierre de cuenta a la vez (sección 15).

**La compra y las ventas en borrador** (decisión del dueño del 22/12/2026, F2c-2). Una compra cambia el costo de la variante, y todo cambio de costo sube la versión de su ficha (`inventory_terms_version`). Desde F2c-2, un cambio solo de costo, por una compra o por «Editar costo», **no invalida** las ventas en borrador: la compra bloquea esos borradores antes que las variantes y pasa sus líneas a la versión y al costo nuevos, y la venta se confirma con el costo vigente. Un cambio de precio sigue respondiendo `PRICE_CHANGED`. Detalle: [contrato de Ventas, 18](sales-contract.md#18-un-cambio-solo-de-costo-no-invalida-el-borrador-f2c-2).

Además:
- **Lecturas** («Lo que debo», historial, último costo): no bloquean ni escriben.
- **La misma `operationId`** con el mismo contenido devuelve el recibo con `idempotent: true`. Con otro contenido responde `IDEMPOTENCY_CONFLICT` (F2c-2 usa el código de Ventas y Gastos).
- **Dos compras a la vez de la misma variante:** las serializa el bloqueo de la variante, y la segunda promedia sobre el resultado de la primera.
- **Una venta mientras se compra:** también la serializa el bloqueo de la cuenta. La venta copia el costo anterior o el nuevo, nunca uno a medias.

## 9. Privacidad, cierre de cuenta y copia de seguridad

### 9.1 Datos personales nuevos
Un proveedor puede ser una persona natural. Son datos personales:
- del proveedor: nombre, teléfono y nota;
- de la compra: `supplierNameSnapshot`, `invoiceReference`, `note` y `voidReason`;
- de los abonos: `methodNote`, `reference` y `reason`;
- de la deuda inicial: `note` y su motivo de anulación.

No son datos personales los costos, cantidades e identificadores, ni el nombre y el SKU del producto.

### 9.2 Reglas
- Nada de esto aparece en los logs ni en los recibos de idempotencia (4.9).
- Ni la tienda ni la API pública ven proveedores, compras ni costos.
- Respuestas privadas con `Cache-Control: private, no-store`, como el resto del panel.

### 9.3 Cierre de cuenta (`ACCOUNT_PRIVACY_STEPS`)
Según la regla de `Agents.md`:
- **Proveedores:** nombre → `privacy_serial(id)` y su clave normalizada en minúsculas; teléfono y nota → `NULL`. No es `privacy_name()` porque el nombre es único por cuenta: con un mismo texto para todos, el segundo proveedor chocaría. Aceptado por el dueño (22/12/2026), igual que los detalles de la sección 15.
- **Compras:** `supplierNameSnapshot`, `invoiceReference`, `note`, `paidMethodNote` y `voidReason` → `privacy_text(id)` cuando tienen valor. Así se cumplen los CHECK que exigen el nombre y el motivo de anulación.
- **Abonos** (`methodNote`, `reference`, `reason`) **y deuda inicial** (`note`, `voidReason`): `privacy_text(id)` cuando tienen valor.
- **Recibos** (`purchase_operations`): se borran, como los demás recibos (entra en `privacy_delete_ok`).
- Las líneas, los equipos de una línea, las partes de un abono y proveedor ↔ variante no guardan datos personales: no cambian.
- Las tablas inmutables (`purchases`, `purchase_lines`, `supplier_payments`, `supplier_payment_allocations` y `supplier_opening_debts`) entran en `privacy_update_ok` en la migración de F2c-1.
- Todo se siembra en `src/scripts/privacy-fixture.ts` para que `test:s-3-migration-postgres` lo compruebe.

**«Anonimizar cliente»** no aplica: un proveedor no es un cliente. Un «Borrar datos del proveedor» (nombre y teléfono anónimos, la historia queda) se propone para una fase posterior, si un proveedor lo pide.

### 9.4 Orden del cierre
Las tablas nuevas no se borran: se anonimizan y quedan, como ventas y gastos.

### 9.5 El cierre con deuda a proveedores (C7)
No bloquea, porque la deuda es del dueño con un tercero y la app no la cobra ni la paga. La pantalla de cierre avisa: «Les debes $X a n proveedores; al cerrar, perderás este registro».

### 9.6 Copia de seguridad (B-1)
- La huella añade `compras` (cuántas), `totalComprado` (Σ `total` de las `REGISTERED`) y `deudaProveedores` (Σ deuda derivada).
- `filas` ya cuenta todas las tablas de `public`, también las nuevas.
- `compareFingerprints` trata una clave nueva como **opcional cuando la huella guardada no la tiene**. Así, `verificar` sigue aceptando las copias anteriores a F2c-1 (C6).
- Prueba: `test:backup-postgres`, con las compras del *fixture* de privacidad (una registrada de 47.000 y una anulada; deuda de 32.000). Implementado en F2c-1.

## 10. Casos límite

| Caso | Comportamiento |
|---|---|
| Compra con la misma variante dos veces | `DUPLICATE_ITEM`: se suma en una línea. |
| Costo 0 (regalo o muestra) | Válido. Baja el promedio; la vista previa lo dice. |
| Flete sin líneas con valor | Se reparte por cantidad (6.2). |
| Compra de $0 con crédito | No hay crédito: `creditAmount = 0`. |
| Variante con costo nulo y stock | Toma el costo de la compra (6.1). |
| Variante archivada entre armar y registrar | `VARIANT_ARCHIVED` con la línea; no se registra nada. |
| El precio o el costo cambió en otra pestaña | La vista previa del servidor recalcula. Con `expectedTotal`, `TOTAL_CHANGED`. El promedio siempre se calcula con el costo del momento del bloqueo. |
| IMEI ya registrado en otra variante | `IMEI_TAKEN` con la línea y el producto, como I-5a. |
| Cantidad enorme (desborde) | `BUCKET_LIMIT`, como hoy (`int` de PostgreSQL). Los importes, hasta `1e15` por línea; si no, `AMOUNT_TOO_LARGE`. |
| Anular con equipos ya vendidos o con existencias insuficientes | Pregunta 1 (opción A: `PURCHASE_STOCK_GONE`, con cuántas faltan por línea). |
| Anular con abonos | `PURCHASE_HAS_PAYMENTS`. |
| Abono mayor que la deuda | `PAYMENT_EXCEEDS_DEBT`. |
| Dos abonos a la vez | Se serializan; el segundo ve la deuda ya reducida. |
| Proveedor con el mismo nombre | `SUPPLIER_DUPLICATE`, con el normalizado de Gastos («Distribuidora  Sur» = «distribuidora sur»). |
| Proveedor inactivo en una compra nueva | `SUPPLIER_INACTIVE`. |
| Fecha futura o de más de 5 años | `INVALID_PURCHASE_DATE`. |
| Cuenta cerrándose | `ACCOUNT_CLOSED`, como el resto. |
| Respuesta perdida al registrar | El reintento con la misma `operationId` devuelve la compra registrada; no duplica existencias. |

## 11. Fases

Cada fase se publica sola y funciona con la API nueva y el panel anterior, y al revés.

| Fase | Qué entra | Migración |
|---|---|---|
| **F2c-1: esquema** | Las tablas de la sección 4, las columnas de los movimientos, el origen `PURCHASE`, los triggers de inmutabilidad y privacidad, el *fixture* de privacidad, el orden de bloqueo en `Agents.md` y la prueba de bloqueos. Además, la huella de B-1 (9.6). Ningún código escribe todavía. | Sí, aditiva |
| **F2c-2: API de proveedores y compras de contado** | Proveedores (crear, editar, inactivar y reactivar), proveedor ↔ variante, registrar una compra de contado con `expectedTotal`, promedio, flete, precio de una variante sin precio, equipos con IMEI, idempotencia, lista y detalle. Un cambio solo de costo no invalida los borradores de Ventas. Lo que se movió: sección 16. | No |
| **F2c-2b: entradas que promedian** | `unitCost` en las entradas que ya existen (deuda del 09/12) y el promedio en la importación de Excel y las entradas manuales (2A), con la función de F2c-2. Hecha: sección 20. El costo antes y después de cada entrada pidió dos columnas (decisión del dueño, 23/12/2026). | Sí, aditiva |
| **F2c-3: interfaz de Compras** | «Compras» en el menú: lista, «Registrar compra» (proveedor, líneas con búsqueda o escaneo, flete, pago y resumen con el costo antes → después), detalle y comprobante interno. «Proveedores» en la ficha de la variante y «Registrar compra» desde ella. Pantalla de proveedores. | No |
| **F2c-4: crédito, «Lo que debo» y abonos** | Crédito y vencimiento, abonos (a lo más antiguo o elegido), reverso, deuda inicial con un proveedor, «Lo que debo» (lista por proveedor y detalle) y el aviso en el cierre de cuenta. Hecha: sección 18. | No |
| **F2c-5: anular una compra** | Anulación según la pregunta 1 (1A), con vista previa, y anular una deuda inicial. Hecha: sección 19. «Anular y copiar en una nueva» quedó fuera del alcance de esta fase. | No |
| **F2c-5b: liberar IMEI** | Volver a registrar los IMEI de una compra anulada, como equipos nuevos. Hecha: sección 21. | Sí, sin reescribir filas |
| **F2c-6: Inicio y enlaces** | «Invertido en mercancía», «Pagado a proveedores» y «Lo que debo» en Inicio, con las deudas en «Requiere tu atención» y los enlaces entre la compra y la ficha ([sección 22](#22-f2c-6-compras-en-inicio)). El aviso en Gastos con enlace y elegir un proveedor registrado en «Enviar al proveedor» de I-4 pasaron a F2c-7. | No |
| **F2c-7: devoluciones y cierre** | Devoluciones al proveedor con crédito o reembolso, saldo a favor, costo propio de cada equipo en la venta (3A), el aviso de Gastos y el proveedor registrado en «Enviar al proveedor». Hecha: sección 23. **Cierra el módulo.** | Sí, aditiva |

## 12. Criterios de salida (al terminar F2c-5)

1. El costo promedio coincide con la fórmula de D1 en las pruebas: variantes con 0, 1 y muchas unidades; costo nulo; los tres cubos; equipos; y residuos de redondeo de 1 peso.
2. El flete reparte exactamente su total, también con 1, 2 y 200 líneas, con valor 0 y con residuos.
3. Ninguna compra registrada se edita. Una anulación deja stock, cubos, equipos, costo y deuda como dice la regla, en la misma transacción.
4. La deuda derivada nunca es negativa, y cada abono suma sus partes y se revierte entero.
5. La utilidad de Inicio da lo mismo antes y después de una compra, y solo cambia el costo de las ventas confirmadas después.
6. Las suites de privacidad (`test:s-3-migration-postgres`), bloqueos (`test:account-lock-postgres`) y copia (`test:backup-postgres`) incluyen las tablas nuevas.
7. Dos cuentas: ninguna ve ni escribe proveedores, compras ni abonos de la otra (FK compuestas y pruebas HTTP).
8. Una respuesta perdida no duplica existencias ni deuda.
9. Pasan lint, typecheck, pruebas y build, y las pruebas de navegador de Compras a 1440 y 375 px.

## 13. Preguntas para el dueño

**Respondidas el 22/12/2026: 1A, 2A y 3A** (sección 2).

### Pregunta 1: anular una compra cuyas unidades ya se vendieron

| Opción | Qué pasa | Pros | Contras |
|---|---|---|---|
| **A. Solo si lo comprado sigue en existencias** (recomendada) | Se anula si los tres cubos tienen al menos la cantidad de cada línea y, si son equipos, si cada equipo sigue disponible. Si no, `PURCHASE_STOCK_GONE`, con cuántas faltan. El costo se deshace (6.5). | Stock y costo exactos. Simple de explicar y probar. | Una compra errada que ya se vendió en parte no se anula: se corrige con un ajuste de existencias y editando el costo, o con la devolución de F2c-7. |
| B. Anular lo que quede | Sale lo que hay (hasta la cantidad de la línea); lo vendido se da por vendido. La deuda se anula entera. El costo no cambia. | Siempre se puede anular. | El inventario queda sin la parte vendida pero la deuda desaparece entera. El costo de lo que se vendió queda con el promedio de una compra que «no existió». Más difícil de entender. |
| C. Sin anulación: solo devolución al proveedor | Las compras nunca se anulan; los errores se corrigen con devoluciones (F2c-7) y ajustes. | Un solo camino. | Obliga a adelantar F2c-7; un error de digitación queda en el historial como devolución. |

### Pregunta 2: ¿qué hacen con el costo las otras entradas de mercancía?
Hoy la importación de Excel, la entrada de repuestos y la ficha **reemplazan** el costo, y la entrada manual no tiene costo.

| Opción | Qué pasa | Pros | Contras |
|---|---|---|---|
| **A. Toda entrada con costo promedia; editar en la ficha reemplaza** (recomendada) | Compras, Excel con entrada, alta inicial, entrada de repuestos y la entrada manual si se escribe un costo usan D1. La ficha («Editar costo») y la columna Costo de un Excel **sin** entrada siguen siendo «poner el costo», para corregir. La entrada de repuestos pasa a ser una compra sin proveedor o desaparece en favor de Compras. | Una sola regla para el stock que entra. La ficha sigue sirviendo para corregir. | Cambia el comportamiento de Excel y de Repuestos, que el dueño ya conoce. Hay que explicarlo en la vista previa («costo 9.000 → 9.167»). |
| B. Solo Compras promedia | Excel, la ficha y Repuestos siguen reemplazando. | Nada de lo publicado cambia. | Dos reglas: el mismo stock vale distinto según por dónde entró. Una carga de Excel después de una compra borra el promedio. |
| C. Todo promedia, también la ficha | Editar el costo en la ficha ajusta con un movimiento de revaluación. | El costo siempre es un promedio. | Ya no se puede corregir un costo mal escrito sin trucos; necesita un concepto nuevo (revaluación). |

### Pregunta 3: costo de los equipos con IMEI al venderlos

| Opción | Qué pasa | Pros | Contras |
|---|---|---|---|
| **A. El costo propio de cada equipo** (recomendada, en F2c-7 o antes si el dueño lo pide) | Al vender, la línea de un producto por unidad toma como costo el promedio de los `purchaseCost` de los equipos elegidos (o el de referencia si alguno no tiene). La utilidad de un celular es exacta. | Es lo que el dueño sabe: «este lo compré a 500». | Cambia Ventas (el costo de la línea ya no sale de la ficha en `UNIT`) y sus pruebas; hay que cuidar la conversión de pedidos. |
| B. El promedio de la variante para todo | Sin cambios en Ventas: el equipo de $500.000 y el de $700.000 cuentan $600.000. | Nada nuevo. Un solo costo por variante. | La utilidad de cada venta de celulares no es real, aunque el total del mes se acerca. |

## 14. Fuera de este bloque

- Cartera de clientes (F6), facturación y reportes (F5).
- Copias en la nube y cifrado.
- Pedidos a proveedores (órdenes de compra antes de recibir) y recepciones parciales.
- Impuestos (IVA descontable), multimoneda y retenciones.
- Costeo por lotes, FIFO o fechas de vencimiento.
- Mover a Compras los gastos ya registrados que eran mercancía (3.3).

## 15. F2c-1: el esquema

Migración `20261222100000_purchases`, aplicada en producción por el dueño y publicada (22/12/2026), solo aditiva: no cambia ni borra ninguna fila. Ningún código escribe en las tablas nuevas hasta F2c-2. Despliegue: [runbook](despliegue-f2c-1.md).

**Qué crea:** las 9 tablas de la sección 4, los enums `PurchaseStatus` y `SupplierItemSource`, y en `inventory_movements` las columnas `unitCost`, `costTotal`, `purchaseId` y `purchaseLineId` (nulas). Amplía 4 CHECK y 3 funciones, que siguen aceptando todo lo que ya aceptaban.

**Lo que garantiza la base** (además de los CHECK de la sección 4):

| Regla | Error |
|---|---|
| Una compra entra `REGISTERED`, con fecha válida (6.11) y con un proveedor activo de la misma cuenta. | `INVALID_PURCHASE_DATE`, `SUPPLIER_INACTIVE` |
| Compras, líneas y equipos de una línea no se editan ni se borran. La compra solo pasa una vez a `VOIDED`, con sus tres campos; la línea recibe una vez sus tres valores de la anulación. | `PURCHASE_HISTORY_IMMUTABLE`, `PURCHASE_FINAL` |
| Al confirmar la transacción, la compra cuadra: al menos una línea, Σ valores = subtotal, Σ flete repartido = flete. | `PURCHASE_TOTALS` |
| Cada línea tiene entradas `PURCHASE` que suman su cantidad y su costo con flete; anulada, también salidas iguales. | `PURCHASE_LINE_STOCK` |
| En `UNIT`: tantos equipos como unidades, posiciones 0 a q−1, una entrada por equipo con su costo y Σ costos = costo de la línea; el `purchaseCost` del equipo es su costo con flete. | `PURCHASE_LINE_UNITS`, `PURCHASE_UNIT_COST` |
| No se añade una línea a una compra anulada ni una variante archivada. | `PURCHASE_FINAL`, `VARIANT_ARCHIVED` |
| Lo pagado de cada compra o deuda inicial queda entre 0 y lo fiado; una anulada no tiene pagos netos. | `SUPPLIER_DEBT_NEGATIVE`, `PURCHASE_HAS_PAYMENTS` |
| Las partes de un abono suman su monto y van al documento elegido; un reverso deshace cada parte una sola vez, con el mismo monto y método, y no se revierte un reverso. Abonos y partes son de solo inserción. | `SUPPLIER_PAYMENT_PARTS`, `SUPPLIER_PAYMENT_REVERSAL`, `INVALID_PAYMENT_DATE` |
| Movimientos: `PURCHASE` lleva compra, línea y costo, y es `IN` o `OUT`; ningún otro origen lleva compra. El costo va solo en una entrada (de cualquier origen) o en la salida de una anulación, con `unitCost` = `costTotal ÷ cantidad` redondeado a la mitad hacia arriba. | CHECK `inventory_movements_purchase_check` y `_cost_check` |
| Un equipo pasa de `AVAILABLE` a `WRITTEN_OFF` con `PURCHASE_VOIDED`, y esa acción no sirve para otra cosa. | `INVENTORY_UNIT_TRANSITION` |
| Toda llave foránea incluye la cuenta (y el proveedor, en compras y abonos): nada apunta a otra cuenta. | — |

**Lo que decidió la implementación:**

- **Numeración:** `max(number) + 1` de la cuenta, bajo el bloqueo de la cuenta, con `(ownerId, number)` único. No hay tabla de contadores.
- **La salida de una anulación sale de cualquier cubo**, porque la opción 1A cuenta los tres (C8). F2c-5 toma primero lo disponible, después lo averiado y después lo que está donde el proveedor (sección 19).
- **Una deuda inicial tampoco se anula con pagos netos**, como la compra: primero se revierten sus abonos.
- **Proveedor ↔ variante se borra con la variante** (`ON DELETE CASCADE`): I-12 permite borrar una variante sin historial, y esa relación no es historia.
- **La validez de lo que el panel calcula** (el promedio, el reparto del flete, el precio de una variante sin precio) la prueba la API desde F2c-2. La base solo exige que los registros cuadren entre sí.

**Ensayos:** `test:f2c-1-migration-postgres` (consulta previa antes y después, cada regla con sus casos inválidos, 3 equipos por 1.000.000 → 333.333, 333.333 y 333.334, 12 compras a la vez de una variante y una compra de 200 líneas); `test:s-3-migration-postgres` (privacidad); `test:account-lock-postgres` (bloqueos); `test:backup-postgres` (huella).

## 16. F2c-2: la API de proveedores y compras de contado

Rama `f2c-2` (22/12/2026), sin migración y sin interfaz; publicada en `main` el 22/12/2026 con autorización del dueño. Código: [rutas](../catalog-api/src/routes/purchase.routes.ts), [repositorio](../catalog-api/src/repositories/purchase.repository.ts), [cálculos](../catalog-api/src/services/purchases.ts), [esquemas](../catalog-api/src/schemas/purchase.schema.ts) y [borradores de Ventas](../catalog-api/src/services/draft-cost.ts).

### 16.1 Endpoints

Todos van bajo `/api`, exigen sesión y solo ven la cuenta propia: el recurso de otra cuenta responde 404. Los importes son pesos enteros en texto. Una escritura lleva `operationId` y `requestId` (UUID) y responde `{ result: { …, idempotent } }`: 201 la primera vez y 200 al repetirla con el mismo contenido.

| Método y ruta | Qué hace |
|---|---|
| `GET /suppliers?q=&status=active\|inactive\|all&page=` | Lista de 50 por página, por nombre. `q` busca en el nombre (sin mayúsculas ni espacios de más) o, con 3 dígitos o más, en el teléfono. Cada uno con `purchases` y `lastPurchasedOn`. |
| `POST /suppliers` | Crea: `name` (2 a 120), `phone` y `note` opcionales. El nombre es único por cuenta, sin distinguir mayúsculas ni espacios. |
| `GET /suppliers/:id` | Detalle. |
| `PATCH /suppliers/:id` | Edita nombre, teléfono o nota con `expectedVersion`. |
| `POST /suppliers/:id/deactivate` y `/reactivate` | Con `expectedVersion`. Un inactivo no recibe compras nuevas. |
| `POST /purchases` | Registra una compra de contado (16.2). |
| `GET /purchases?supplierId=&from=&to=&status=REGISTERED\|VOIDED\|all&page=` | Lista de 25 por página, de la más reciente a la más antigua. Cada fila trae `lines` y, desde F2c-3, `units` (Σ de las cantidades). |
| `GET /purchases/:id` | Detalle con las líneas y los equipos. |
| `GET /inventory/variants/:id/suppliers` | «A quién le compro esto»: los proveedores de la variante con su último costo y fecha, calculados de las compras registradas. |

**Ejemplo: crear un proveedor** (datos de prueba).

```json
POST /api/suppliers
{ "operationId": "…", "requestId": "…", "name": "  distribuidora   EJEMPLO ", "phone": "300 000 0000" }

201 { "result": { "supplier": { "id": "…", "name": "distribuidora EJEMPLO", "phone": "3000000000", "note": null,
  "active": true, "version": 1, "createdAt": "…", "updatedAt": "…" }, "idempotent": false } }
```

**Ejemplo: registrar una compra.** La variante A tenía 10 unidades a $9.000; la B no tenía precio.

```json
POST /api/purchases
{ "operationId": "…", "requestId": "…", "supplierId": "…", "purchasedOn": "2026-12-22",
  "payment": { "method": "CASH" }, "freight": "3000", "expectedTotal": "63000",
  "lines": [ { "itemId": "A…", "quantity": 5, "unitCost": "9000" },
             { "itemId": "B…", "quantity": 10, "unitCost": "1500", "newSalePrice": "5000" } ] }

201 { "result": { "purchase": { "id": "…", "number": 1, "label": "CP-0001", "status": "REGISTERED", "purchasedOn": "2026-12-22",
  "supplier": { "id": "…", "name": "distribuidora EJEMPLO", "active": true }, "subtotal": "60000", "freight": "3000", "total": "63000",
  "paidAmount": "63000", "paidMethod": "CASH", "creditAmount": "0",
  "lines": [
    { "position": 0, "itemName": "…", "quantity": 5, "unitCost": "9000", "lineValue": "45000", "freightShare": "2250",
      "landedTotal": "47250", "landedUnitCost": "9450", "stockBefore": 10, "costBefore": "9000", "costAfter": "9150", "units": [] },
    { "position": 1, "itemName": "…", "quantity": 10, "unitCost": "1500", "lineValue": "15000", "freightShare": "750",
      "landedTotal": "15750", "landedUnitCost": "1575", "stockBefore": 0, "costBefore": null, "costAfter": "1575",
      "newSalePrice": "5000", "units": [] } ] }, "idempotent": false } }
```

(Se omiten algunos campos: `id` de las líneas, `sku`, notas, fechas y `version`.) Un error responde su código y una frase:

```json
409 { "error": "SUPPLIER_INACTIVE", "message": "El proveedor está inactivo: no se le registran compras nuevas. Reactívalo o elige otro." }
```

**Ejemplo: «A quién le compro esto».**

```json
GET /api/inventory/variants/A…/suppliers
200 { "result": { "itemId": "A…", "suppliers": [ { "supplierId": "…", "name": "distribuidora EJEMPLO", "active": true, "purchases": 1,
  "last": { "purchaseId": "…", "label": "CP-0001", "purchasedOn": "2026-12-22", "unitCost": "9000", "landedUnitCost": "9450" } } ] } }
```

### 16.2 Registrar una compra

En una sola transacción y en el orden de la sección 8: bloqueo de la cuenta → bloqueo de identidad (si hay equipos) → recibo → ventas en borrador de esas variantes → proveedor → variantes, por `id`. Después:
1. Valida las variantes (6.7, 6.8) y los equipos (6.3).
2. Calcula los valores y el flete (6.2) y compara `expectedTotal`, si viene.
3. Número `max + 1` de la cuenta.
4. Por línea: el promedio (6.1) con el costo antes y después, la entrada `PURCHASE` con su costo (una por equipo en `UNIT`), el stock y la ficha (costo nuevo, o la ficha nueva con `newSalePrice`; un repuesto, con precio 0).
5. Proveedor ↔ variante y el recibo, que guarda solo identificadores, número, estado y cantidad de líneas.

Contado: `paidAmount = total`. Una compra de $0 (todo regalado) no lleva medio de pago. Un medio `OTHER` exige `methodNote`.

Límites: 200 líneas, 500 equipos por compra (100 por línea), cantidad de 1 a 100.000, costo de 0 a 1e15 y precio de 1 a 1e12. El cuerpo admite hasta 256 KiB.

### 16.3 Errores

| HTTP | Códigos |
|---|---|
| 400 | `INVALID_PURCHASE_INPUT`, `INVALID_SUPPLIER_INPUT`, `INVALID_PURCHASE_QUERY`, `INVALID_PURCHASE_DATE`, `DUPLICATE_ITEM`, `AMOUNT_TOO_LARGE`, `UNITS_COUNT_MISMATCH`, `UNITS_NOT_ALLOWED`, `PRICE_NOT_FOR_PART`, `IMEI_REPEATED`, `SERIAL_REPEATED` |
| 404 | `SUPPLIER_NOT_FOUND`, `PURCHASE_NOT_FOUND`, `VARIANT_NOT_FOUND` |
| 409 | `SUPPLIER_DUPLICATE`, `SUPPLIER_INACTIVE`, `INVALID_SUPPLIER_TRANSITION`, `VERSION_CONFLICT`, `VARIANT_ARCHIVED`, `KIND_NOT_SUPPORTED`, `PRICE_REQUIRED`, `PRICE_ALREADY_SET`, `IMEI_TAKEN`, `SERIAL_TAKEN`, `BUCKET_LIMIT`, `TOTAL_CHANGED` (con el total calculado), `IDEMPOTENCY_CONFLICT` |

Cada uno lleva una frase en español, sin códigos crudos; los que señalan líneas traen `details.itemIds` y los de IMEI, `details.imei`. Un error de la base nunca llega al panel: las reglas que también comprueba la base (proveedor inactivo, fecha, variante archivada) se traducen a la misma frase. Los registros solo llevan el código y la ruta, nunca un nombre, teléfono o nota.

### 16.4 Lo que se movió respecto a la sección 11

- **Borrar un proveedor sin historial:** no entra. El alcance de F2c-2 pide inactivar y reactivar; borrar queda para cuando el dueño lo pida.
- **Vista previa:** no hay un endpoint aparte. El panel calcula y manda `expectedTotal`; si no coincide, `TOTAL_CHANGED` con el total del servidor. El costo antes → después se lee en la respuesta.
- **Pago parcial:** no entra. F2c-2 es solo de contado; crédito y pagos parciales van en F2c-4 (sección 18).
- **`unitCost` en las entradas que ya existen y el promedio en Excel y entradas manuales:** pasan a F2c-2b (decisión 2A). La función `averageCost` queda lista para reutilizarla. Hecho: sección 20.
- **El costo de cada equipo en Ventas (3A):** al final de F2c.

### 16.5 Decisiones de la implementación

- **Base del promedio:** en `QUANTITY`, los tres cubos (C8). En `UNIT`, los equipos `AVAILABLE`, `RESERVED`, `DAMAGED`, `IN_REPAIR` y `AT_SUPPLIER`, contados antes de los nuevos (6.1).
- **Motivo del movimiento:** «Compra CP-0001», sin el nombre del proveedor (privacidad).
- **Un servicio** no se compra: `KIND_NOT_SUPPORTED`.
- **Las escrituras de proveedores también toman el bloqueo de la cuenta,** por simplicidad y para no cruzarse con una compra del mismo proveedor.
- **Variante repetida en la compra:** `DUPLICATE_ITEM`, antes de abrir la transacción.

### 16.6 Pruebas

- Unitarias ([purchases.test.ts](../catalog-api/src/services/purchases.test.ts)): el promedio (stock 0, sin costo, redondeo a la mitad hacia arriba), el flete (residuo, todo a $0, una línea, 200 líneas) y el costo de cada equipo.
- `test:purchases-postgres` (9 comprobaciones): proveedores; una compra de punta a punta con flete y promedio; idempotencia y conflicto; dos cuentas; los rechazos con su frase sin registrar nada; equipos con IMEI; los borradores de Ventas; 10 compras a la vez con números consecutivos y sin bloqueos mutuos; listas.
- `test:account-lock-postgres`: la etapa de compras usa ahora el repositorio real contra una venta, un movimiento y el cierre de cuenta.

## 17. F2c-3: pantallas de Proveedores y Compras

Publicada el 22/12/2026 desde la rama `f2c-3`, sin migración. Usa la API de la sección 16. Código: [páginas](../catalog-generator/app/dashboard/compras), [componentes](../catalog-generator/components/purchases) y [reglas del panel](../catalog-generator/lib/purchases-ui.mjs).

### 17.1 Qué ve el dueño

- **Menú:** «Compras», en el grupo Productos junto a Inventario. En el teléfono va en «Más». Tiene dos pestañas, **Compras** (`/dashboard/compras`) y **Proveedores** (`/dashboard/compras/proveedores`), como las de Vender.
- **Proveedores:**
  - lista de 50 por página, con búsqueda por nombre o teléfono y el filtro Activos/Inactivos;
  - «Nuevo proveedor» (nombre, teléfono y nota);
  - el detalle (`?proveedor=<id>`): editar, desactivar o reactivar, sus últimas 5 compras y «Registrar compra».
- **Nueva compra** (`/dashboard/compras/nueva`):
  - **Proveedor:** se busca entre los activos. Si no existe, «Crear «X»» lo crea ahí mismo y lo deja elegido.
  - **Fecha:** hoy en Bogotá, de hoy a cinco años atrás.
  - **Productos:** la búsqueda de Vender por nombre, SKU o código de barras, en Inventario y en Repuestos. Enter con un código exacto (un lector) lo agrega. La misma variante otra vez suma una unidad (o un equipo) a su línea: el servidor quiere una línea por variante.
  - **Cada línea:** el costo actual y el último costo con ese proveedor (que llena el costo si está vacío), la cantidad y el costo por unidad sin flete. Si se vende y no tiene precio, pide el precio de venta. Un repuesto va sin precio.
  - **Equipos con IMEI:** un campo por equipo; la cantidad es el número de IMEI. Enter en el último abre el siguiente. Luhn avisa sin bloquear, como en I-5a.
  - **Flete** opcional, y factura y nota en «Factura y nota (opcional)».
  - **Pago:** solo «De contado», con su medio de pago. desde F2c-4, también «Fiado» y «Una parte y otra» (sección 18).
  - **Resumen,** siempre a la vista (a la derecha en el escritorio y debajo en el teléfono): subtotal, flete y total, y por línea el costo con flete y cómo queda el costo promedio, del actual al nuevo. Repite las reglas 6.1 a 6.3 solo para mostrarlas: el servidor calcula de nuevo.
  - **Al terminar,** «Compra CP-000N registrada», con «Ver la compra» y «Hacer otra compra» (que conserva el proveedor).
- **Compras:**
  - filtros por proveedor y por fechas (Todas, Hoy, Este mes, Rango);
  - cada fila con número, fecha, proveedor, unidades y total;
  - el detalle (`?compra=<id>`) con las líneas, el flete repartido, el costo con flete, el costo antes → después y los IMEI con su costo.
- **Ficha de la variante** (pestaña Ficha de Inventario y de Repuestos): «A quién le compro esto», con cada proveedor, su último costo (y con flete, si cambia), la fecha y el enlace a la compra, y «Registrar compra», que abre la compra con esa variante. No aparece en un servicio ni en un producto archivado. Si falla, lo dice ahí y la ficha sigue.

### 17.2 Registrar sin duplicar

- **Una clave de idempotencia por formulario** (`operationId`), creada al abrirlo y renovada solo con «Hacer otra compra». Cada envío lleva un `requestId` nuevo.
- **Un envío a la vez:** mientras envía, el botón se bloquea y un segundo clic no hace nada.
- **Tras un corte de red,** «Reintentar» manda la misma clave y el mismo cuerpo: si la compra ya había entrado, el servidor la devuelve y no se duplica.
- **Si se cambia el formulario tras un corte** y la compra sí había entrado, la misma clave con otro contenido responde `IDEMPOTENCY_CONFLICT`, con «Ver mis compras». Así nunca se registra dos veces.
- **`TOTAL_CHANGED`:** muestra el total del servidor junto al del panel y «Registrar por $X», que reenvía con ese `expectedTotal` y la misma clave (el primer intento no registró nada).

### 17.3 Errores

Cada error muestra un título y la frase del servidor, nunca un código crudo, con una salida clara:
- `SUPPLIER_INACTIVE`: «Reactivar proveedor» (lee su versión y lo reactiva) y luego registrar de nuevo, sin perder lo escrito.
- `SUPPLIER_DUPLICATE`: «Usar ese proveedor».
- `VERSION_CONFLICT`: «Recargar».
- Sin conexión o 5xx: «Reintentar».
- Los errores que traen `details.itemIds` (precio que falta, variante archivada, IMEI) marcan sus líneas.

Antes de enviar, el panel revisa la cantidad, el costo, el precio que falta, los IMEI, la fecha, el proveedor y el medio de pago. Así la mayoría de los errores salen junto a su línea.

### 17.4 Ajuste en la API

La lista de compras no traía las unidades de cada compra, que la pantalla pide por fila. `GET /purchases` añade `units` (Σ de las cantidades de sus líneas) en cada fila, con una consulta agrupada para la página. Es aditivo: el panel publicado lo ignora, y el panel nuevo con una API anterior muestra las líneas («2 líneas») en su lugar. Sin migración. Lo prueba `test:purchases-postgres`.

### 17.5 Pruebas

- `scripts/verify-purchases-ui.mjs`, en `npm test` del panel: el promedio, el flete y el costo de cada equipo con los ejemplos del contrato; el resumen con las mismas cifras que el servidor; las validaciones de cantidad, costo, precio faltante, IMEI, fecha y proveedor; las respuestas de la API (con y sin `units`); y los errores.
- `test:purchases-browser`, con el panel, la API y PostgreSQL locales (`lightPhotosStack`; no guarda nada en Descargas):
  - crear un proveedor;
  - una compra de 2 líneas con flete, donde el resumen muestra el promedio que guarda el servidor;
  - el detalle, el costo nuevo en la ficha y «A quién le compro esto»;
  - un proveedor inactivo con «Reactivar»;
  - un doble clic que registra una sola compra;
  - `TOTAL_CHANGED` confirmado una vez;
  - dos equipos con IMEI;
  - los filtros;
  - y a 375 px, la lista, la nueva compra, el resumen, el detalle, los proveedores y la ficha sin desbordes.
- `test:panel-browser`: el menú con «Compras».
- Las suites de navegador con API simulada que abren la ficha (`test:inventory-browser`, `test:store-browser`, `test:store-offers-browser`, `test:units-browser`, `test:warranty-browser`) responden la ruta de «A quién le compro esto» sin proveedores. Si esa consulta falla, la ficha sigue funcionando y la sección dice «No pudimos cargar sus proveedores ahora».

## 18. F2c-4: compras fiadas, abonos y «Lo que debo»

Publicada el 23/12/2026 desde la rama `f2c-4`. Sin migración: usa las tablas y los triggers de F2c-1. Lo que este contrato no decía se resolvió igual que en Cartera; está en 18.3.

### 18.1 Endpoints

Todos exigen sesión, se limitan a la cuenta y las escrituras llevan `operationId` y `requestId` (201 la primera vez, 200 al repetir con `idempotent: true`, `IDEMPOTENCY_CONFLICT` con otro contenido).

| Endpoint | Qué hace |
|---|---|
| `POST /purchases` | `payment` admite crédito. **De contado**, igual que antes: `{ method, methodNote? }`. **Fiado o mixto**: `paidAmount` y `creditAmount` juntos, que suman el total, y `dueDate` opcional. Con `paidAmount: "0"` no va `method`. |
| `GET /purchases`, `GET /purchases/:id` | Añaden `balance`: lo que falta por pagar de esa compra. |
| `GET /payables?page=` | «Lo que debo»: `total`, número de proveedores y, por proveedor (25 por página), `debt`, `overdue`, la deuda más antigua (`oldest`), la compra fiada más antigua sin pagar (`oldestPurchase`) y el último abono no revertido (`lastPayment`). |
| `GET /suppliers/:id/payables` | La cuenta de un proveedor: saldo, deudas abiertas en el orden en que se pagan, movimientos con el saldo después de cada uno, deudas iniciales y abonos con su reparto. |
| `POST /suppliers/:id/opening-debts` | `{ amount, dueDate?, note? }`. |
| `POST /suppliers/:id/payments` | `{ amount, method, methodNote?, reference?, paidOn?, purchaseId? \| openingDebtId?, expectedDebt? }`. |
| `POST /suppliers/:id/payments/:paymentId/reverse` | `{ reason }` de 3 a 300 caracteres. Devuelve el abono original con su `reversal`. |

Errores nuevos, cada uno con su frase en español:

| HTTP | Códigos |
|---|---|
| 400 | `INVALID_DEBT_INPUT`, `INVALID_REVERSAL_INPUT`, `INVALID_DUE_DATE`, `INVALID_PAYMENT_DATE` |
| 404 | `PAYMENT_NOT_FOUND`, `OPENING_DEBT_NOT_FOUND` |
| 409 | `PAYMENT_EXCEEDS_TOTAL`, `CREDIT_AMOUNT_MISMATCH` (con `details.total`), `PAYMENT_EXCEEDS_DEBT` y `BALANCE_CHANGED` (con `details.debt`), `NO_OPEN_DEBT`, `ALREADY_REVERSED`, `PAYMENT_NOT_REVERSIBLE` |

### 18.2 Cómo se aplica un abono

1. **A la deuda elegida** (una compra o una deuda inicial), si el dueño la elige. No puede pasar de lo que falta en ella.
2. **Sin elegir, a la más antigua primero:** por vencimiento, después por el día de la deuda y después por el orden de registro. Una deuda sin vencimiento cuenta como si venciera su propio día, igual que en Cartera una venta sin fecha.
3. Un abono puede repartirse entre varias deudas; el reparto queda guardado (`supplier_payment_allocations`) y se ve en el movimiento («Pagó: CP-0001 $ 60.000, Deuda inicial $ 10.000»).
4. Uno mayor que la deuda se rechaza: no hay saldo a favor con proveedores.
5. «Abonar el total» manda `expectedDebt`. Si lo que se debe cambió mientras tanto, `BALANCE_CHANGED` y no se registra nada.
6. **Revertir** crea otra fila que devuelve cada parte a su deuda. El abono no se borra y se revierte una sola vez.

El saldo se calcula siempre (4.10): crédito de las compras no anuladas + deudas iniciales activas − abonos + reversos. No es un gasto ni toca la utilidad.

### 18.3 Lo que decidió la implementación

- **Vencimiento opcional**, en la compra y en la deuda inicial (4.3, 4.7). Cartera lo exige en la deuda inicial; aquí no. Sin vencimiento, la deuda nunca aparece vencida: dice «Sin vencimiento».
- **Orden de «Lo que debo»:** por el día de la deuda más antigua, no por vencimiento. El día de una deuda inicial es el de su registro.
- **Movimientos en el orden en que se registraron**, como el extracto de Cartera, con su fecha aparte. Así el saldo nunca baja de 0 aunque se registre después algo con fecha anterior. La pantalla muestra primero el más reciente.
- **La nota de un abono** usa la columna `reference` («Nota o referencia», hasta 100 caracteres). `methodNote` solo va con «Otro».
- **Fecha del abono:** hoy o antes. Como en Cartera, no se compara con la fecha de la compra. El reverso lleva la fecha de hoy.
- **Compra de $0:** no queda nada por deber; la pantalla pide «De contado».
- **Proveedor inactivo:** no recibe compras, pero sí abonos y deudas iniciales (6.10), y sigue en «Lo que debo» mientras se le deba.
- **Anular una deuda inicial** llegó con la anulación de compras (F2c-5, sección 19).
- **Cierre de cuenta (9.5):** la vista previa añade `supplierDebts` (total y proveedores). La pantalla lo informa; no pide confirmación ni impide cerrar.
- **Bloqueos:** los de la sección 8, sin uno nuevo: cuenta → recibo → proveedor → compras → deudas iniciales. Las lecturas no bloquean.

### 18.4 Pantallas

- **Nueva compra:** «De contado», «Fiado» y «Una parte y otra». La última pide cuánto se pagó. El resumen dice «Queda debiendo $X a [proveedor]». Vencimiento opcional. Tras `TOTAL_CHANGED`, al confirmar se conserva lo pagado y lo fiado toma la diferencia.
- **Compras › Lo que debo** (`/dashboard/compras/debo`): el total arriba y los proveedores desde la deuda más antigua, cada uno con «Abonar» y su cuenta.
- **Cuenta del proveedor**, la misma en «Lo que debo» y en Proveedores: saldo, «Abonar», «Registrar deuda inicial», «Por pagar» y «Movimientos», donde cada abono tiene «Revertir» con motivo y confirmación.
- **Lista y detalle de compras:** «Debes $X» en la fila y, en el detalle, lo pagado, lo fiado y lo que falta.

Cada acción usa una sola clave: un doble clic o «Reintentar» no la duplica.

### 18.5 Compatibilidad

- **Panel publicado con la API nueva:** todo es aditivo. El detalle viejo diría «De contado» en una compra fiada hecha con el panel nuevo.
- **Panel nuevo con la API publicada:** una compra de contado manda el mismo cuerpo que antes. Una fiada se rechaza con 400, sin registrar nada. «Lo que debo» y la cuenta del proveedor dicen que aún no están disponibles, y el resto de Proveedores funciona.
- **Volver atrás:** con la API anterior, las compras fiadas y los abonos siguen guardados, pero no se ven ni se pueden abonar.

### 18.6 Pruebas

- Unitarias ([payables.test.ts](../catalog-api/src/services/payables.test.ts)): el orden de pago, la deuda más antigua, los estados y los movimientos.
- `test:payables-postgres` (10 comprobaciones): compra fiada y mixta, deuda inicial, abono parcial y total, abono mayor, doble reverso, proveedor inactivo, idempotencia, otra cuenta, abonos y compras a la vez, cierre de cuenta y huella de B-1.
- `scripts/verify-purchases-ui.mjs` (12 comprobaciones) y el aviso del cierre en `scripts/verify-sale-detail-ui.mjs`, en `npm test` del panel.
- `test:payables-browser` (8 comprobaciones), con el panel, la API y PostgreSQL locales a 1440 y 375 px: compra mixta y fiada, «Lo que debo», abonar, revertir, deuda inicial, doble clic, una pantalla atrasada y la API anterior.

## 19. F2c-5: anular compras y deudas iniciales

23/12/2026, rama `f2c-5`, sin migración. Usa las columnas `void*` y los disparadores que F2c-1 dejó listos. Nada se borra.

### 19.1 Rutas

| Ruta | Para qué |
|---|---|
| `GET /purchases/:id/void-preview` | Qué pasaría al anular o por qué no se puede. Solo lee. |
| `POST /purchases/:id/void` | Anula: `operationId`, `requestId`, `expectedVersion`, `reason` (3 a 300) y, opcional, `expectedRevision` (la vista previa que se confirmó). |
| `POST /suppliers/:id/opening-debts/:debtId/void` | Anula una deuda inicial: `operationId`, `requestId` y `reason`. |

Errores nuevos: `INVALID_VOID_INPUT` (400) y, con 409, `PURCHASE_ALREADY_VOIDED`, `PURCHASE_HAS_PAYMENTS`, `PURCHASE_STOCK_GONE` (con cada línea y su frase en `details.lines`), `VOID_PREVIEW_CHANGED`, `OPENING_DEBT_ALREADY_VOIDED` y `OPENING_DEBT_HAS_PAYMENTS`.

Campos añadidos: `lines[].voided` en el detalle de una compra; `voidedAt` y `voidReason` en las deudas iniciales.

### 19.2 Cuándo se puede (decisión 1A)

1. **Sin abonos netos.** Si los tiene, primero se revierten en la cuenta del proveedor.
2. **Todo lo que entró sigue en existencias.** Cada variante tiene al menos la cantidad comprada, sumando los tres cubos (C8). Cada equipo sigue `AVAILABLE`.
3. **O toda la compra, o nada.** Si falla una línea, no se mueve ninguna.

El rechazo dice cuánto falta y de qué: «Ya vendiste 3 de las 10 unidades de X». Dice «vendiste» solo si las ventas desde la compra, menos las devoluciones, cubren lo que falta. Si no, «Ya no están en existencias…». De un equipo dice su IMEI y su estado (vendido, apartado, averiado, en reparación, donde el proveedor, en el taller o dado de baja).

Las unidades iguales no se distinguen: si había 10 cargadores, se compraron 5 y se vendieron 2, quedan 13 y la compra se puede anular.

### 19.3 Qué hace

En una transacción y con los bloqueos de la sección 8 (cuenta → recibo → ventas en borrador → proveedor → compra → artículos → equipos):
- **Salidas `OUT` de origen `PURCHASE`** con la misma compra y línea. Salen primero las disponibles, después las averiadas y después las que están donde el proveedor. Sus costos suman exactamente el de la línea.
- **Equipos:** pasan a `WRITTEN_OFF` con el evento `PURCHASE_VOIDED` y una salida por equipo.
- **Costo:** se deshace como dice 19.4. Los borradores conservan su precio y toman el costo nuevo, como en una compra.
- **Lo que no cambia:** el precio de venta que se puso en la compra y el vínculo proveedor ↔ variante, que queda sin compras ni costo si esa era la única.
- **Derivados:** la compra deja de contar en «A quién le compro esto» y en «Lo que debo». Sigue en la lista, marcada «Anulada», con motivo y fecha.

Un proveedor inactivo no impide anular. No se puede deshacer una anulación.

### 19.4 El costo

`S` y `C` son las existencias y el costo de ese momento; `q` y `T`, la cantidad y el costo con flete de la línea. Se aplica el primer caso que corresponda:

| Caso | Costo que queda |
|---|---|
| No queda ninguna unidad (`S = q`) | El de antes de la compra |
| Nada cambió: `S` y `C` son los que dejó la compra | El de antes de la compra, exacto |
| `C` está en blanco | Sigue en blanco |
| `S × C − T` es negativo | `C`, y la vista previa lo avisa |
| Los demás | `redondear((S × C − T) ÷ (S − q))` |

**Ejemplo.** 10 cargadores a $9.000 y una compra de 5 a $9.500: el promedio pasa a $9.167.
- **Se anula enseguida:** vuelve a $9.000. La fórmula sola daría $9.001, por el redondeo del promedio; por eso existe el segundo caso.
- **Se venden 2 y se anula:** (13 × 9.167 − 47.500) ÷ 8 = $8.959, no $9.000. La fórmula quita el valor de las 5 a su costo de compra, pero las 2 vendidas salieron al promedio.
- **Entra otra compra de 5 a $10.000 y se anula la primera:** (20 × 9.375 − 47.500) ÷ 15 = $9.333, lo mismo que si solo hubiera entrado la segunda.

**Decidido por el dueño (23/12/2026):** con el costo en blanco y unidades que quedan, la compra se anula y el costo sigue en blanco.

**Costo en blanco como resultado.** Un producto nuevo no tenía costo antes de la compra, así que vuelve a quedar sin costo. La tabla no admite `voidCostAfter` nulo junto a `voidStockBefore`: se guarda 0 y la API vuelve a calcular el resultado con las columnas inmutables de la línea (`voidedLine`). **No leas `voidCostAfter` directamente**: un 0 puede significar «sin costo». Quitar este rodeo pide una migración (anotado para T-3).

### 19.5 IMEI de una compra anulada

El equipo dado de baja conserva su IMEI y la base no admite otro igual en la cuenta. **Decidido por el dueño (23/12/2026):** se anula igual y la pantalla avisa antes de confirmar de que esos IMEI no se podrán volver a registrar. **Cambia con F2c-5b:** esos IMEI se pueden volver a registrar como equipos nuevos (sección 21).

### 19.6 Deuda inicial

Se anula entera, con motivo, mientras no tenga abonos netos. Sale de «Lo que debo» y queda en los movimientos, tachada, con su motivo y su fecha. Para corregir un monto, se anula y se registra otra.

### 19.7 Pantallas

- **Detalle de la compra:** «Anular compra» abre la vista previa: unidades que salen y costo antes y después por línea, el pago que deja de contar, lo que se deja de deber y el aviso de los IMEI. Si no se puede, dice por qué, no muestra el botón y enlaza a la cuenta del proveedor o a la ficha.
- Si las existencias o el costo cambiaron desde la vista previa, el servidor lo rechaza (`VOID_PREVIEW_CHANGED`) y se revisa otra vez.
- **Lista de compras:** filtro «Anuladas». Una anulada no suma en el total de la lista.
- **Cuenta del proveedor:** «Anular deuda inicial» en su movimiento.
- **Arreglo:** en el teléfono, «Nueva compra» salía dos veces en Compras y Proveedores (tres con la lista vacía). Ahora sale una.
- **Arreglo de un fallo publicado (F2c-2 a F2c-4):** «Movimientos» de la ficha no cargaba (500) en una variante con compras, porque `GET /inventory/items/:id/movements` devolvía `unitCost` y `costTotal` como `BigInt`. Ahora van como texto. El rechazo de una anulación lleva a esa ficha.

### 19.8 Compatibilidad

- **Panel publicado con la API nueva:** todo es aditivo. Ya mostraba «Compra anulada», sin motivo ni fecha.
- **Panel nuevo con la API publicada:** «Anular compra» dice que aún no está disponible y «Anular deuda inicial» no se ofrece. Lo demás funciona.
- **Volver atrás:** lo anulado sigue anulado y bien contado: la API de F2c-4 ya excluye lo anulado de los saldos y de «A quién le compro esto».

### 19.9 Pruebas

- Unitarias ([purchases.test.ts](../catalog-api/src/services/purchases.test.ts)): el costo, las salidas por cubo y las frases del rechazo.
- `test:purchase-void-postgres` (13 comprobaciones): compra intacta, producto nuevo, los cuatro casos del costo, los tres cubos, unidades vendidas, equipos, abonos, vista previa vieja, idempotencia, borradores, anular a la vez que se vende, deuda inicial, otra cuenta y huella de B-1.
- `scripts/verify-purchases-ui.mjs` (13 comprobaciones), en `npm test` del panel.
- `test:purchase-void-browser` (8 comprobaciones), con la pila real a 1440 y 375 px.

## 20. F2c-2b: toda entrada con costo promedia

**Publicada** el 23/12/2026 desde la rama `f2c-2b`. Lleva la migración aditiva `20261223100000_entry_average_cost`, **aplicada en producción por el dueño** ([runbook](despliegue-f2c-2b.md)). Aplica la decisión 2A: el costo de una variante sale igual por una compra, un Excel o una entrada a mano.

### 20.1 La regla

| Qué se hace | Qué pasa con el costo |
|---|---|
| Entran unidades **con** costo | Se promedia con lo que hay: `(existencias × costo actual + cantidad × costo) ÷ (existencias + cantidad)`, con el redondeo de la sección 6.1. Las existencias son los tres cubos: disponibles, averiadas y en proveedor |
| No había existencias, o la variante no tenía costo | Queda el costo de la entrada |
| Entran unidades **sin** costo | No cambia |
| Se edita el costo (ficha, «Editar costo» o Excel sin entrada) | Lo reemplaza |

**Ejemplo.** 10 cargadores a $9.000 y entran 5 a $9.500: (90.000 + 47.500) ÷ 15 = **$9.167**. El mismo Excel sin las 5 unidades deja el costo en $9.500.

La cuenta la hace siempre el servidor con `entryAverage` ([purchases.ts](../catalog-api/src/services/purchases.ts)), que usa la misma `averageCost` de las compras. Lo que muestra el panel es una vista previa.

### 20.2 Caminos

| Camino | Ruta | Qué cambia |
|---|---|---|
| Entrada a mano en Existencias | `POST /api/inventory/items/:id/movements` | `unitCost` opcional, solo con `IN`. Antes no aceptaba costo |
| Excel con «Stock inicial / Entrada» | `POST /api/inventory/imports` y su confirmación | Costo y entrada en la misma fila promedian. Antes el costo reemplazaba |
| Entrada de repuestos | `POST /api/inventory/variants/:id/part-entries` | Promedia. Antes reemplazaba |
| Alta rápida y «Agregar variantes» | `POST /api/inventory/products/quick` y la de variantes ([I-8b](inventory-v2-contract.md)) | El costo no cambia de regla (no había nada que promediar), pero queda en el movimiento |

**Precio que falta.** El costo vive en la ficha comercial, que exige precio (6.7). Si una variante que se vende no lo tiene, la entrada con costo pide el precio de venta en `newSalePrice`. Un repuesto queda con precio 0, como siempre. Una entrada sin costo nunca pide precio.

### 20.3 Qué queda guardado

La entrada con costo guarda en `inventory_movements` el costo de cada unidad y el total (`unitCost` y `costTotal`, de F2c-1) y el costo de la variante **antes y después** (`costBefore` y `costAfter`, nuevas). `costBefore` vacío con `costAfter` puesto quiere decir «no tenía costo». La regla `inventory_movements_cost_average_check` solo los admite en una entrada con costo.

- **Las compras no los llenan:** ya guardan los suyos en `purchase_lines`.
- **El historial no se toca:** los movimientos anteriores los tienen vacíos y no se recalcula ningún costo.
- No son datos personales: no cambian la limpieza de privacidad.

### 20.4 Excel

- La vista previa muestra por fila el costo antes y después y por qué: «Costo $ 9.000 → $ 9.167 (promedio de 10 unidades a $ 9.000 y 5 unidades que entran a $ 9.500)», «(lo reemplaza)» o «(no cambia, porque la entrada no trae costo)».
- El promedio se vuelve a calcular al confirmar, con las filas bloqueadas. Si una venta, una compra u otra entrada cambió las existencias o el costo y el resultado sería otro, no se guarda nada de esa parte (`IMPORT_STALE`) y se revisa de nuevo.
- «Instrucciones» del archivo explica la regla en una línea.
- Una entrada sin Costo en una variante que no tiene costo sigue siendo un error (`COST_REQUIRED`, I-8c).

### 20.5 Ventas en borrador

Ninguna de estas entradas invalida un borrador si el precio no cambia: toma el costo nuevo ([contrato de Ventas, 18](sales-contract.md#18-un-cambio-solo-de-costo-no-invalida-el-borrador-f2c-2)). Las ventas en borrador se bloquean antes que los artículos (sección 8).

### 20.6 Errores nuevos

| Código | Estado | Cuándo |
|---|---|---|
| `ENTRY_PRICE_REQUIRED` | 409 | Entrada con costo en una variante que se vende y no tiene precio |
| `ENTRY_PRICE_ALREADY_SET` | 409 | Se mandó un precio y la variante ya tiene uno |
| `ENTRY_AMOUNT_TOO_LARGE` | 409 | El valor de la entrada pasa de 1e15 |

### 20.7 Compatibilidad

- **Panel publicado con la API nueva:** funciona. La entrada a mano va sin costo, como antes. Su vista previa del Excel muestra el costo ya promediado, sin la explicación.
- **Panel nuevo con la API publicada:** una entrada a mano **con costo** se rechaza (400) y no guarda nada; sin costo funciona. El Excel sigue reemplazando el costo, y así lo muestra.
- **Vista previa abierta durante el despliegue:** se rechaza con `IMPORT_STALE` y se revisa de nuevo.
- **La migración va antes del código.** La API publicada (`dae2f59`) funciona con ella aplicada.

### 20.8 Fuera

Salidas y ajustes negativos; Inicio (F2c-6); devoluciones al proveedor y costo por equipo con IMEI (F2c-7); liberar IMEI (F2c-5b, sección 21). Los equipos con IMEI recibidos fuera de Compras y la conversión a unidades no cambian.

### 20.9 Pruebas

- Unitarias: `purchases.test.ts`, `inventory.test.ts` e `inventory-import.test.ts`.
- `test:entry-cost-postgres` (12 comprobaciones por HTTP): cada camino, la misma compra y entrada a mano dejan el mismo costo, también con averiadas; idempotencia; otra cuenta; vista previa vieja; borradores; entradas, compra, importación y ventas a la vez.
- `test:f2c-2b-migration-postgres` (5 comprobaciones): la consulta previa antes y después, filas intactas y los casos inválidos de la regla.
- Panel: `verify-inventory-v2-ui.mjs`, `verify-inventory-import.mjs` y `verify-spare-parts-ui.mjs`, en `npm test`; `test:entry-cost-browser` (4 comprobaciones), con la pila real a 1440 y 375 px.

## 21. F2c-5b: el IMEI de una compra anulada se puede volver a registrar

**Publicada** el 23/12/2026 desde la rama `f2c-5b`. Lleva la migración `20261223200000_release_voided_identity`, **aplicada en producción por el dueño** ([runbook](despliegue-f2c-5b.md)).

### 21.1 La regla

- Un IMEI es único entre los equipos que lo **ocupan** en la cuenta. Lo ocupa cualquiera, en cualquier estado, menos el que salió porque se anuló su compra.
- Al registrar otra vez ese IMEI se crea un equipo **nuevo**. El anulado no revive: conserva su IMEI, su serial, sus eventos y su lugar en el detalle de la compra anulada.
- El serial sigue la misma regla: si no, un equipo con serial seguiría sin poder registrarse.
- Un equipo dado de baja por **otra causa** (averiado, el proveedor no respondió) sigue ocupando su IMEI, como antes.
- Otra cuenta puede usar el mismo IMEI, como antes.

### 21.2 El esquema

| Objeto | Cambio |
| --- | --- |
| `inventory_units."identityReleasedAt"` | Columna vacía: cuándo dejó de ocupar su IMEI y su serial. No es un dato personal. |
| `inventory_units_identity_released_check` | Solo puede tenerla un equipo dado de baja. |
| `inventory_units_live_{imei1,imei2,serial}_key` | Índices únicos **parciales**, solo entre los equipos que ocupan su identidad. Sustituyen a los tres únicos de I-5a. |
| `inventory_units_ownerId_{imei1,imei2,serial}_idx` | Índices normales: los parciales no sirven para buscar entre todos los equipos. |
| `inventory_unit_guard` | Al entrar un equipo, pone la fecha a los de compras anuladas que tengan ese IMEI (en cualquiera de los dos huecos) o ese serial. La fecha se pone una sola vez, solo con el evento `PURCHASE_VOIDED`, y no se quita. |

**No se reescribe ninguna fila.** Las compras anuladas antes de la migración quedan cubiertas porque la base mira el evento al registrar el IMEI, no al migrar.

Un índice parcial por `status` no bastaba: también liberaría las bajas por otra causa, y PostgreSQL no admite mirar los eventos en la condición de un índice.

### 21.3 Caminos

| Camino | Control |
| --- | --- |
| Compras, «Registrar equipos» (entradas), «Convertir a por unidad», equipo de reposición del proveedor y devolución de una venta sin IMEI | `identifierTaken`, el mismo para todos, dentro de la transacción y bajo el bloqueo de la cuenta. |
| Servicio técnico: pasar a inventario un equipo abandonado | Ya no toma por suyo el equipo de una compra anulada: entra como nuevo. |
| Alta rápida | No recibe IMEI: crea la referencia y los equipos entran por compra o por «Registrar equipos». |
| Excel | No da entrada a equipos con IMEI. Sin cambios. |

La respuesta a un IMEI ocupado no cambia: `IMEI_TAKEN` o `SERIAL_TAKEN`, con el producto que lo tiene. Si dos compras registran a la vez el mismo IMEI liberado, entra una y la otra recibe `IMEI_TAKEN`.

### 21.4 Búsqueda

- Por IMEI o serial sale primero el equipo que lo ocupa. Si solo queda el anulado, sale ese.
- `GET /inventory/units/lookup` añade `voidedPurchases`: `[{ id, label }]`, las compras anuladas donde estuvo.
- El panel lo dice aparte, con enlace: «También estuvo en la compra anulada CP-000N». Si solo queda el anulado: «Es de la compra anulada CP-000N. Puedes volver a registrar este IMEI.» En el teléfono va dentro de la ficha, que tapa la página.
- El historial del equipo anulado dice «Baja por anular su compra» (antes salía el código `PURCHASE_VOIDED`).

### 21.5 Anular una compra

El aviso «no se podrán volver a registrar» (19.5) se quita. Ahora: «Los N equipos se dan de baja. Si los compras de nuevo, registra sus IMEI otra vez: entran como equipos nuevos.»

### 21.6 Privacidad y copia de seguridad

Sin cambios. El cierre de cuenta anonimiza los dos equipos y cada uno recibe su propio código. La huella B-1 no añade cifras.

### 21.7 Compatibilidad

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona como antes: sigue rechazando el IMEI de una compra anulada. |
| API nueva sin la migración | **No debe pasar:** falla todo lo que lee equipos. La migración va primero. |
| Panel nuevo + API anterior | El aviso dice que se puede volver a registrar, pero la API responde `IMEI_TAKEN` hasta que termine su despliegue. No guarda nada; se repite después. |
| Panel anterior + API nueva | Se puede volver a registrar, aunque al anular aún salga el aviso viejo. |

### 21.8 Pruebas

- `test:release-imei-postgres` (7 comprobaciones por HTTP): anular con 2 IMEI y registrarlos en otra compra; búsqueda; cada camino; todos los estados que siguen ocupando, también en la base; dos compras a la vez, 8 rondas; otra cuenta; cierre y huella de B-1.
- `test:f2c-5b-migration-postgres` (6 comprobaciones, con 20.005 equipos): la consulta previa antes y después, filas sin tocar ni reescribir, búsquedas con índice, equipos anulados antes de migrar y casos inválidos.
- Panel: `verify-inventory-units-ui.mjs`, en `npm test`; `test:release-imei-browser` (pila real, a 1440 y 375 px).

### 21.9 Fuera

Devoluciones al proveedor y costo por equipo en Ventas (F2c-7), Inicio (F2c-6) y la forma de anonimizar.

## 22. F2c-6: Compras en Inicio

Sin migración. Escrita el 23/12/2026 en la rama `f2c-6`. Inicio dice, para el periodo elegido, cuánto se invirtió en mercancía y cuánto se pagó a proveedores; y, sin periodo, cuánto se debe hoy. **Nada de esto entra en la utilidad:** `profit.ts` no cambia.

### 22.1 Definiciones

| Cifra | Qué suma |
| --- | --- |
| **Invertido en mercancía** (`purchases.invested`) | `total` de las compras `REGISTERED` con `purchasedOn` en el periodo. Incluye el flete. Una compra anulada no cuenta en ningún día. |
| **Pagado a proveedores** (`purchases.paid`) | `paidAmount` de esas mismas compras, más los abonos con `paidOn` en el periodo, menos los reversos con su propio `paidOn` en el periodo (el día en que se revierte). |
| **Lo que debo hoy** (`payables.balance`) | Saldo de todas las compras fiadas y deudas iniciales activas. Usa la misma consulta que «Lo que debo» (`documentsSql`), así que coincide con `GET /payables`. No depende del periodo y no se compara. |

- **«Pagado» puede ser negativo:** si hoy se revierte un abono de ayer y no hay más movimientos, hoy queda en `−monto`. Un periodo que incluya los dos días da 0.
- **Cambio frente a la primera versión de este contrato** (6.11 y 7.3), decidido por el dueño en el prompt de F2c-6: una compra anulada desaparece del día de la compra; ya no resta en el día de la anulación. Por eso las cifras de un periodo pasado bajan si después se anula una de sus compras. En las ventas no es así: allí la devolución resta el día en que ocurre.
- **Comparación:** con el mismo periodo anterior que la utilidad (R2b). Si el anterior es 0, «Sin datos para comparar»; si el porcentaje no dice nada, la diferencia en pesos. Va en gris: invertir más no es bueno ni malo.

**Ejemplo**, con todo hecho hoy, salvo donde se dice:

| Movimiento | Invertido | Pagado | Debo |
| --- | --- | --- | --- |
| Compra de contado de $ 100.000 con $ 10.000 de flete | + 110.000 | + 110.000 | — |
| Compra fiada de $ 200.000 | + 200.000 | — | + 200.000 |
| Compra mixta de $ 300.000, con $ 120.000 de contado | + 300.000 | + 120.000 | + 180.000 |
| Abono de $ 50.000 | — | + 50.000 | − 50.000 |
| Se revierte un abono de ayer de $ 30.000 | — | − 30.000 | + 30.000 (ayer había bajado 30.000) |
| Compra de $ 77.000, anulada | — | — | — |
| **Total de hoy** | **610.000** | **250.000** | **330.000** |

### 22.2 API

`GET /api/dashboard/summary` añade, con la misma validación de periodo ([detalle](dashboard-summary.md#compras-f2c-6-bloques-opcionales-purchases-y-payables)):
- `purchases`: `invested`, `paid`, `purchasesCount` y `previous` con lo mismo.
- `payables`: `balance`, `suppliers`, y `overdue` y `dueSoon` con cuántas deudas, cuánto, a cuántos proveedores y hasta tres de ellos.
- `attention.payablesOverdueCount` y `attention.payablesDueSoonCount`: número de deudas.
- `setup.hasPurchases`: si la cuenta ha registrado alguna compra. Una anulada cuenta.
- `modules.purchases`.

Es una sentencia más, en la misma transacción de solo lectura, con el dueño como parámetro en cada tabla. No toma bloqueos. `GET /purchases/:id` añade `productId` y `part` a cada línea.

### 22.3 Panel

- **Inicio → Compras:** una tarjeta debajo de las de utilidad con las tres cifras, los enlaces «Ver compras» y «Lo que debo», y la línea «La inversión no resta de tu utilidad». En el celular, tres filas compactas dentro de la misma tarjeta.
- **Sin ninguna compra registrada:** no hay tarjeta; «Primeros pasos» pide «Registra tu primera compra». Un negocio que ya había terminado los otros pasos vuelve a ver «Primeros pasos» hasta su primera compra.
- **Requiere tu atención:** una fila por proveedor, primero las vencidas (rojo) y después las que vencen entre hoy y dentro de 7 días (naranja). Lo que vence hoy no está vencido. Una deuda sin vencimiento no aparece. Se nombran hasta tres proveedores por color, los de fecha más antigua, y el resto va en una fila con «Ver». «Abonar» abre la cuenta del proveedor en «Lo que debo» con el formulario del abono (`?proveedor=<id>&abonar=1`).
- Una cuenta con deudas iniciales y sin compras no ve la tarjeta, pero sí la atención.
- **Enlaces:** en el detalle de una compra, cada variante abre su ficha (Inventario o Repuestos). En los movimientos de la ficha, «Compra CP-0001» y su anulación abren la compra.

### 22.4 Compatibilidad

| Combinación | Qué pasa |
| --- | --- |
| Panel nuevo + API anterior | No llegan los bloques ni `setup.hasPurchases`: no hay tarjeta, paso ni filas nuevas. En la compra, la variante se ve sin enlace. |
| Panel anterior + API nueva | Ignora los campos nuevos. |

### 22.5 Pruebas

- `src/services/dashboard-purchases.test.ts` (4 unitarias).
- `test:dashboard-purchases-postgres` (8 comprobaciones por HTTP): contado con flete, fiada y mixta; abono y reverso; anuladas; atención; medianoche de Bogotá; la utilidad no cambia; otra cuenta; 3.000 deudas.
- Panel: `verify-dashboard-ui.mjs`, `test:dashboard-browser` (API simulada, también la anterior) y `test:dashboard-purchases-browser` (pila real, a 1440 y 375 px).

### 22.6 Fuera

- Devoluciones al proveedor y costo por equipo en Ventas (F2c-7), reportes con exportación (Q-4) y recordatorios por WhatsApp a proveedores.
- El aviso de Gastos con enlace a Compras (7.4) y elegir un proveedor registrado en «Enviar al proveedor» (6.9) se hicieron en F2c-7 (sección 23).

## 23. F2c-7: devoluciones al proveedor, saldo a favor y costo por equipo

**Publicada** el 23/12/2026 desde la rama `f2c-7`. Lleva la migración aditiva `20261224100000_supplier_returns`, **aplicada en producción por el dueño** ([runbook](despliegue-f2c-7.md)). Con esta fase, el módulo de Compras queda **cerrado**; lo que se deja para después está en 23.9.

### 23.1 La devolución

- Etiqueta DP-0001, DP-0002… por cuenta. Lleva motivo (3 a 300 caracteres), fecha (desde el día de la compra hasta hoy) y una forma de arreglo: **crédito** o **reembolso**.
- **De una compra:** se elige cuánto de cada línea, o qué equipos. No puede pasar de lo que queda de esa línea ni de lo que hay **disponible** o **en el proveedor**. Lo averiado se envía primero al proveedor (I-4).
- **De lo que está en el proveedor, sin compra:** se elige el proveedor. Un equipo que entró por Compras se devuelve por su compra (`RETURN_HAS_PURCHASE`), porque ahí están su proveedor y su costo.
- Un equipo devuelto queda dado de baja como «Devuelto al proveedor».
- No se edita ni se borra: la base lo impide. Se **revierte** entera, una sola vez y con motivo.

### 23.2 Valor y costo

- La salida vale el costo con flete de la línea (`landedTotal`). Las últimas unidades se llevan el residuo, así que las partes suman la línea al peso.
- Un equipo vale su propio costo con flete. Sin compra, vale su costo o el de referencia; sin ninguno, `RETURN_COST_REQUIRED`.
- El promedio se deshace con la regla de la anulación (19): `(existencias × costo − valor) ÷ lo que queda`. Si da negativo, se deja el costo de hoy y se avisa. Si no queda ninguna unidad, el costo se queda como está; si se devuelve **toda** la línea y nada cambió desde la compra, vuelve el de antes.
- Los borradores de venta toman el costo nuevo y conservan su precio.

**Ejemplo.** 10 cargadores en existencias a $ 9.000. Se compran 10 más, fiados, a $ 12.000 y $ 5.000 de flete: total $ 125.000, $ 12.500 cada uno, y el costo pasa a $ 10.750. Se devuelven 3 con crédito:

| Dato | Antes | Después |
|---|---|---|
| Existencias | 20 | 17 |
| Costo promedio | $ 10.750 | (20 × 10.750 − 37.500) ÷ 17 = $ 10.441 |
| Lo que se debe | $ 125.000 | $ 87.500 |
| Invertido en mercancía | $ 125.000 | $ 125.000 |
| Devuelto al proveedor | $ 0 | $ 37.500 |

### 23.3 El dinero

- **Crédito:** paga primero lo que se debe de esa compra y después lo más antiguo de ese proveedor. Lo que sobra queda como **saldo a favor** con él.
- **Saldo a favor:** se usa en la próxima compra (`payment.supplierCreditAmount`; pagado + fiado + saldo = total) o en un abono (`fromCredit: true`). Nunca más de lo que hay ni de lo que se debe.
- **Reembolso:** el dinero que vuelve, con su medio y su referencia. No es una venta ni toca la deuda.
- **Otro valor (`amount`, opcional):** el proveedor puede reconocer menos que el costo, hasta $ 0. Desde F2c-8, la diferencia cuenta como pérdida el día de la devolución ([24.1](#241-la-pérdida)).
- El crédito aplicado se guarda como un `supplier_payment` con `fromCredit = true`. Así la deuda se calcula igual que antes, también con la API anterior.
- Revertir un abono hecho con saldo a favor devuelve ese monto al saldo.

### 23.4 Revertir

Todo vuelve a entrar donde estaba, al costo con que salió, y se deshace el crédito o el reembolso. Si nada cambió desde la devolución, vuelve el costo exacto; si algo cambió, entra promediando.

Lo impiden: el saldo ya usado (`RETURN_CREDIT_USED`; primero se revierte el abono que lo usó), una variante archivada (`VARIANT_ARCHIVED`), un producto que cambió de tipo (`RETURN_VARIANT_CHANGED`) o que ya se revirtió. Una compra con devoluciones vigentes no se anula (`PURCHASE_HAS_RETURNS`).

### 23.5 Costo por equipo en Ventas (3A)

Al confirmar una venta con IMEI, la línea copia el costo propio de sus equipos: con varios, el promedio redondeado, porque la línea guarda un solo costo unitario. Si alguno no tiene costo propio, la línea conserva el de la variante. Las variantes por cantidad siguen con el promedio. Las ventas pasadas no se tocan.

**Ejemplo.** Un equipo comprado a $ 300.000 en una variante que promedia $ 400.000 se vende a $ 700.000: la línea guarda $ 300.000 y la utilidad es $ 400.000. Antes habría dado $ 300.000.

Vender no mueve el promedio de la variante: sigue siendo una referencia, y puede separarse del costo de los equipos que quedan.

### 23.6 Esquema y API

Migración aditiva, sin reescribir filas:
- Tablas: `supplier_returns`, `supplier_return_lines`, `supplier_return_units` y `supplier_credit_entries` (el libro del saldo a favor: la suma es el saldo, y la base no la deja bajar de 0).
- Columnas: `supplierId`, `supplierReturnId` y `supplierReturnLineId` en `inventory_movements`; `fromCredit` y `supplierReturnId` en `supplier_payments`.
- Cinco reglas de `inventory_movements` e `inventory_unit_events` se amplían con el origen `SUPPLIER_RETURN`.

| Ruta | Qué hace |
|---|---|
| `GET /supplier-returns/options?purchaseId=` o `?itemId=` | Lo que se puede devolver |
| `POST /supplier-returns/preview` | Valor, existencias, costo y deuda antes y después, y `revision` |
| `POST /supplier-returns` | Registra; con `expectedRevision`, rechaza si algo cambió (`RETURN_PREVIEW_CHANGED`) |
| `GET /supplier-returns`, `GET /supplier-returns/:id` | Lista y detalle |
| `POST /supplier-returns/:id/reverse` | Revierte, con `expectedVersion` y motivo |

También cambian: la compra trae `returns`, `paidWithCredit` y `lines[].returned`; `GET /payables` y `GET /suppliers/:id/payables` traen `credit`; las acciones de I-4 hacia o desde el proveedor aceptan `supplierId` (el nombre se copia); Inicio trae `purchases.returned`, `payables.credit` y `setup.hasSupplierDebts`.

**Bloqueos:** `lockAccountForMoney` → recibo → borradores de venta → proveedor → compra → deuda inicial → devolución (`supplier_returns`) → artículos → equipos.

**Privacidad:** el motivo, el motivo de la reversión, el medio y la referencia del reembolso se anonimizan al cerrar la cuenta. La huella de B-1 suma lo devuelto y el saldo a favor.

### 23.7 Panel

- «Devolver al proveedor» en el detalle de una compra y en Existencias o Equipos de la ficha, para lo que está en el proveedor. Muestra cómo quedan existencias, costo y deuda antes de confirmar.
- «Tienes a favor» en «Lo que debo», en la cuenta del proveedor («Usar saldo a favor») y en «Nueva compra».
- «Enviar al proveedor» y las otras acciones con proveedor dejan elegir uno registrado; sigue siendo opcional y se puede escribir otro nombre.
- **Gastos:** si la descripción o la categoría parece mercancía, sugiere registrarla en Compras. Nunca bloquea.
- **Inicio:** «Devuelto al proveedor» va en su propia línea y no baja «Invertido en mercancía». La tarjeta sale también si solo hay deudas iniciales. «Primeros pasos» no vuelve por la primera compra: a quien terminó los demás pasos solo se le sugiere en una línea.

### 23.8 Compatibilidad y pruebas

- **API nueva y panel anterior:** funciona; no ofrece devolver. Las devoluciones salen como «Abono» en la cuenta del proveedor.
- **Panel nuevo y API anterior:** no ofrece devolver desde una compra y no muestra saldos. Elegir un proveedor registrado en «Enviar al proveedor» se rechaza sin guardar nada hasta que la API se actualice.
- **API anterior con la migración aplicada:** funciona igual que antes ([ensayo](despliegue-f2c-7.md#ensayos-locales)).
- `supplier-returns.test.ts` (unitarias), `test:supplier-returns-postgres` (18 comprobaciones por HTTP), `test:f2c-7-migration-postgres` (5), y las tablas nuevas en `test:s-3-migration-postgres` y `test:backup-postgres`.
- Panel: `verify-supplier-returns-ui.mjs` en `npm test` y `test:supplier-returns-browser` (pila real, a 1440 y 375 px).

### 23.9 Pendientes al cerrar el módulo

**F2c-8:** hecha en la rama `f2c-8` ([24](#24-f2c-8-pérdida-por-devolución-e-imei-de-un-equipo-devuelto)).

**Otros:**

- Notas crédito electrónicas de la DIAN (facturación) y reportes con exportación (Bloque B).
- Un reembolso no se convierte en crédito, ni al revés: se revierte y se registra de nuevo.
- Recordatorios a proveedores por WhatsApp y garantía del proveedor como trámite con seguimiento.

## 24. F2c-8: pérdida por devolución e IMEI de un equipo devuelto

Hecha en la rama `f2c-8` (24/12/2026), con la migración `20261229100000_release_returned_identity` **sin aplicar** y el código **sin publicar** ([runbook](despliegue-f2c-8.md)). Las dos cosas las decidió el dueño el 23/12/2026.

### 24.1 La pérdida

- Pérdida = valor de lo devuelto (su costo con flete) − lo que reconoció el proveedor. Con todo reconocido, es 0.
- Cuenta en la **fecha de la devolución**, en la utilidad bruta y en la neta, con crédito o con reembolso.
- Una devolución revertida deja de contar, como en «Devuelto al proveedor».
- La calcula la única función de utilidad (`profit.ts`). No necesita migración: los datos ya se guardaban, así que las devoluciones de antes también cuentan en su día. **La utilidad de días pasados puede bajar** si hubo devoluciones reconocidas por menos.

**Ejemplo.** Se devuelve un celular que costó $ 500.000 y el proveedor reconoce $ 450.000. Ese día la utilidad baja $ 50.000.

**En la API**, `costOfSales` incluye la pérdida, y `supplierReturnLoss` dice cuánta es. Así, ventas menos costo sigue dando la utilidad también en el panel anterior.

**En el panel**, «Cómo se calcula tu utilidad» separa «Costo de lo vendido» y «Pérdida en devoluciones al proveedor»; la segunda línea sale solo si hay pérdida. Al devolver por menos, se avisa que la diferencia cuenta como pérdida.

**Bajas de inventario (decisión del dueño, 26/12/2026).** Una baja (I-4) también resta de la utilidad, bruta y neta, el día en que se registra:

- Resta el costo que ya copiaba el movimiento (`lossTotal`): el del equipo o, si no tiene, el de referencia. Cuentan las bajas desde averiado y desde el proveedor. Una baja sin costo no resta nada; Inventario ya dice cuántas hay.
- **Una pérdida no cuenta dos veces.** Lo que un cliente devuelve dañado ya conserva su costo como pérdida el día de esa devolución (regla de R2b), así que darlo de baja después no vuelve a restar. En un equipo se sabe por su IMEI. En un producto por cantidad no se sabe cuál es cuál: las primeras bajas se toman como las devueltas. Si la venta no tenía costo, la devolución no restó nada y la baja sí cuenta.
- En la API, `writeOffLoss` dice cuánto es y ya está dentro de `costOfSales`. En el desglose sale «Pérdida por bajas de inventario», solo si hay.
- No necesita migración, y las bajas de antes cuentan en su día: **la utilidad de esos días baja al publicar**.
- «Pérdidas del mes» de Inventario sigue sumando todas las bajas a su costo, también las de lo devuelto dañado. Por eso puede ser mayor que la línea de Inicio.

**Ejemplo.** Un cliente devuelve dañados 2 cables que costaron $ 8.000 y otro se cae en la vitrina. Se dan de baja los 3: la utilidad de ese día baja $ 8.000, no $ 24.000. Los otros $ 16.000 ya se perdieron el día de la devolución.

**Límite conocido.** Si lo devuelto dañado por un cliente se devuelve después a un proveedor que reconoce menos de su costo, o se repara y se vuelve a vender, su costo sigue contando en la devolución del cliente y otra vez en la operación nueva. Viene de la regla de R2b, que no devuelve el costo de lo dañado; F2c-8 no la cambia.

### 24.2 El IMEI de un equipo devuelto

Como en F2c-5b ([21](#21-f2c-5b-el-imei-de-una-compra-anulada-se-puede-volver-a-registrar)): el IMEI y el serial de un equipo devuelto al proveedor se pueden volver a registrar, por cualquier camino, y entra como un **equipo nuevo**. El devuelto conserva su IMEI, sus eventos y su devolución.

- **Solo con la devolución vigente.** Si se revirtió, el equipo volvió y ocupa su IMEI, también si después se da de baja por otra causa.
- **Una devolución ya no se revierte si su equipo se volvió a registrar** (`RETURN_IMEI_REUSED`): quedarían dos equipos con el mismo IMEI.
- La búsqueda por IMEI abre el equipo vigente y dice en qué devoluciones estuvo (`supplierReturns`).
- Lo hace cumplir la base (`inventory_unit_guard`). La migración solo reemplaza esa función.

### 24.3 Compatibilidad

| Combinación | Qué pasa |
|---|---|
| Migración aplicada y API anterior | Funciona igual: rechaza el IMEI devuelto antes de llegar a la base |
| API nueva sin la migración | Todo funciona menos volver a registrar un IMEI devuelto, que falla sin guardar nada. Por eso la migración va primero |
| API nueva y panel anterior | El desglose suma las dos pérdidas dentro de «Costo de lo vendido». El IMEI se puede registrar; no sale el aviso |
| Panel nuevo y API anterior | Sin la línea de pérdida ni el aviso. Volver a registrar el IMEI se rechaza |

### 24.4 Pruebas

- Bajas: `profit.test.ts`; `test:dashboard-postgres` (bordes del día de Bogotá, lo devuelto dañado antes y después, sin costo, mes = suma de días y otra cuenta); `test:inventory-damaged-postgres` y `test:inventory-units-postgres`, con las operaciones reales, por cantidad y por IMEI.
- `profit.test.ts`: la pérdida en el costo, un día sin ventas y la suma de los días del mes.
- `test:supplier-returns-postgres` (20): la pérdida con crédito, con reembolso, con $ 0, otro día y revertida; el IMEI cruzado, por serial, de una devolución revertida y con dos compras o una reversión a la vez.
- `test:f2c-8-migration-postgres` (6): consulta previa antes y después, solo cambia una función, ninguna fila reescrita, casos inválidos y vuelta atrás.
- Panel: `verify-dashboard-ui.mjs`, `verify-inventory-units-ui.mjs` y `test:supplier-returns-browser` a 1440 y 375 px.

## Anexo A: consulta de solo lectura sobre gastos

Para el dueño, en el SQL Editor de Supabase. Solo lee: abre una transacción de solo lectura y la cierra con `ROLLBACK`.
- Devuelve, por categoría, cuántos gastos confirmados hay y cuánto suman.
- También cuántos tienen palabras que sugieren mercancía en la descripción y cuántos tienen proveedor.
- Nunca muestra descripciones, proveedores, montos sueltos ni datos de clientes.

Cambia `TU_CORREO` por el correo de tu cuenta.

```sql
BEGIN TRANSACTION READ ONLY;
SELECT c.name AS categoria,
       count(*) AS gastos,
       coalesce(sum(e.amount), 0) AS total,
       count(*) FILTER (WHERE e.description ~* '(mercanc|compra|surtid|inventari|proveedor|pedido|repuesto|pantalla|bateri|forro|vidrio|cargador|cable|audifon|celular|accesorio)') AS parecen_mercancia,
       coalesce(sum(e.amount) FILTER (WHERE e.description ~* '(mercanc|compra|surtid|inventari|proveedor|pedido|repuesto|pantalla|bateri|forro|vidrio|cargador|cable|audifon|celular|accesorio)'), 0) AS total_parecen_mercancia,
       count(*) FILTER (WHERE e."supplierName" IS NOT NULL) AS con_proveedor
FROM expenses e
JOIN expense_categories c ON c.id = e."categoryId" AND c."ownerId" = e."ownerId"
JOIN users u ON u.id = e."ownerId"
WHERE e.status = 'CONFIRMED' AND lower(u.email) = lower('TU_CORREO')
GROUP BY c.name
ORDER BY total DESC;
ROLLBACK;
```

Probada en local, en una base de prueba migrada con todas las migraciones (datos sintéticos): devuelve una fila por categoría y termina sin cambiar nada. Si `parecen_mercancia` es alto en «Otros gastos» o «Papelería e insumos», dímelo y decidimos si se corrigen a mano (3.3).
