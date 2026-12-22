# S-1: diagnóstico de datos personales y cierre de cuenta

Fecha: 10/12/2026. Rama `s-1-diag`, sobre `main` 2110340 (C-8b despliegue 2 publicado). Solo lectura del código y de las migraciones; no se cambió código ni se consultó producción. Las cifras reales se obtienen con [docs/sql/s-1-conteos.sql](sql/s-1-conteos.sql), que ejecuta el dueño.

Este documento no decide la política: describe el estado actual, propone opciones y deja las preguntas para el dueño. No es asesoría legal; la referencia normativa del país (Ley 1581 de 2012 y la retención de libros contables) debe confirmarla un asesor.

## 1. Resumen

1. **El cierre de cuenta no toca a los clientes del vendedor.** `customers` (nombre, teléfono, correo, dirección, notas) y las copias del cliente en `Sale` quedan completas e indefinidamente después del cierre. El cierre solo limpia lo que es del vendedor y es público (tienda, catálogos, banners, fotos, perfil, recibos de la tienda) y la identidad de acceso del usuario.
2. **Los recibos de idempotencia de ventas, pagos, abonos y garantías guardan datos personales.** `SaleOperation.responseSnapshot` y `sale_money_operations.responseSnapshot` guardan la venta completa con `customerName`, `customerPhone` y las instantáneas del cliente; los recibos `WARRANTY_CLAIM_*` de `compatibility_operations` guardan el motivo del cliente. Es lo mismo que C-7b corrigió para la tienda. `sale_money_operations` y `compatibility_operations` son de solo inserción: hoy no se pueden limpiar ni al cerrar la cuenta.
3. **Varias tablas de historial con texto libre o identificadores del cliente son inmutables y no tienen excepción para cuentas cerradas**: motivos de garantía (`warranty_claims`, `warranty_claim_events`), IMEI vendidos (`sale_line_units`), libro de dinero (`sale_payment_entries`, `customer_credit_entries`, `customer_receipts`), historial de gastos. Para anonimizarlas hace falta migración en los triggers.
4. **Un cliente no se puede borrar** (`DELETE /customers/:id` responde 405 `CUSTOMER_DELETION_NOT_ALLOWED`) y no existe «anonimizar cliente». El vendedor puede editar la ficha, pero las copias en ventas, recibos y garantías siguen. Si un cliente pide la supresión de sus datos, hoy no hay forma completa de atenderla.
5. **`requestHash` es sha-256 sin secreto** de la petición, que incluye nombre y teléfono en las operaciones de ventas y clientes. Un teléfono colombiano tiene unos 10⁹ valores: con la base filtrada, el hash se invierte por fuerza bruta en minutos. Es un dato seudónimo, no anónimo.
6. **Dos `console.error(error)` genéricos** (`middlewares/error.middleware.ts:34`, `controllers/catalog.controller.ts:24` y `:74`) imprimen el error completo; un error de validación de Prisma incluye los argumentos de la consulta, que pueden contener datos del cliente. El resto de logs ya registra solo códigos.

Recomendación: **opción (c), mezcla por tabla** (sección 5): al cerrar la cuenta se borran los recibos de idempotencia, se anonimizan los textos y los identificadores del cliente en los documentos y se conservan montos, fechas, cantidades e identificadores internos. Antes, una fase sin migración que deje de escribir datos personales en los recibos nuevos (sección 6).

## 2. Alcance y método

- Modelos de `catalog-api/prisma/schema.prisma` con columnas de texto libre, contacto o identificadores de personas o dispositivos.
- Triggers de las migraciones (`CREATE TRIGGER` y sus funciones) para saber qué se puede cambiar o borrar.
- Escritura de recibos (`*Operation.create`) y cálculo de `requestHash` en servicios y repositorios.
- Cierre de cuenta: `services/account-closure.service.ts` (petición) y `services/account-closure-worker.ts` (limpieza).
- Logs: todos los `console.*` fuera de `src/scripts`.

«Del vendedor» = dato de la persona dueña de la cuenta (o de su negocio). «Del cliente» = dato de un tercero, cliente del vendedor; el vendedor es el responsable y la plataforma el encargado.

## 3. Inventario

Columnas: **De quién** (V = vendedor, C = cliente del vendedor, P = proveedor, que puede ser persona natural). **Mutable**: qué permite la base. **Cierre**: qué hace hoy el cierre de cuenta. **Hash**: si esos datos entran en un `requestHash` o equivalente.

### 3.1 Cuenta y negocio del vendedor

| Tabla | Columnas con datos personales | De quién | Mutable | Cierre | Hash |
| --- | --- | --- | --- | --- | --- |
| `users` | `email`, `name`, `passwordHash`, `googleId`, `emailVerifiedAt` | V | Sí | `email` → `<id>@closed.invalid`; el resto a `null`; `role` USER. La fila se conserva (FK `Restrict` de casi todo) | No |
| `account_action_tokens` | `emailAtIssue`, `tokenHash` | V | Sí | Se borran en la petición de cierre | `tokenHash` = hash del token, no de datos personales |
| `business_profiles` | `businessName`, `whatsappPhone`, `phone`, `email`, `address`, `nit`, redes, `mapUrl`, `logoUrl`, `quotationTerms` | V | Sí | **Se borra** (y el logo de Storage) | No |
| `catalogs` | `name`, `nit`, `whatsappPhone`, `phone`, `email`, `address`, redes, `logoUrl`… | V | Sí; tras el cierre solo el trabajo de limpieza (`guard_closed_catalog_write`) | Sin pedidos: **se borra**. Con pedidos: se conserva anonimizado («Catálogo cerrado», campos a `null`) | No |
| `catalog_banners` | imágenes | V | Igual que `catalogs` | **Se borran** | No |
| `store_operations` (C-7b) | Ninguno (CHECK: solo números, booleanos e ids) | — | `UPDATE` prohibido; `DELETE` solo con la cuenta cerrada | **Se borran** | sha-256 de la petición (perfil, tienda) |
| `orders.quotationSellerSnapshot` | Nombre, NIT, teléfonos, dirección, horario del vendedor | V (a veces C, si el vendedor lo escribió ahí) | Sí | **Se conserva** (decisión 3 de [gestión de datos personales](personal-data-management.md#cerrar-una-cuenta)); al anonimizar el pedido el vendedor elige qué campos retirar | No |
| `account_closure_jobs` | Rutas de Storage | V | Sí | Se conserva (fase COMPLETE) | No |

### 3.2 Clientes y pedidos

| Tabla | Columnas | De quién | Mutable | Cierre | Hash |
| --- | --- | --- | --- | --- | --- |
| `customers` | `fullName`, `phone`, `email`, `address`, `notes` | C | Sí (PATCH); **no se borra** (405) y tiene FK `Restrict` desde ventas, pedidos, deudas, abonos y créditos | **Nada** | Sí: crear/editar cliente vía venta (`SaleOperation`) |
| `orders` | `customerName`, `customerPhone`, `customerEmail`, `customerAddress`, `notes`, `customerConsentAt/Version` | C | Sí; tras el cierre solo el trabajo de limpieza | El cierre **exige** que todos estén anonimizados (`ACCOUNT_ORDERS_REQUIRE_REVIEW`) y no haya PENDING/CONFIRMED. Anonimizar: «Cliente anonimizado», teléfono vacío, resto `null`, borra `order_customer_operations` | `idempotencyKey` (no es dato personal) |
| `order_items` | `productName`, `variantLabel` (texto que el cliente pudo personalizar) | V, a veces C | Sí | Al anonimizar, el vendedor puede retirar `productName` | No |
| `order_customer_operations` | Solo ids | — | Sí | Se borran al anonimizar el pedido | sha-256 de la petición (ids) |
| `order_deletion_markers` | `keyHash` | — | — | Cascade con el catálogo | Hash de la clave de idempotencia |

### 3.3 Ventas y dinero

| Tabla | Columnas | De quién | Mutable | Cierre | Hash |
| --- | --- | --- | --- | --- | --- |
| `Sale` | `customerName`, `customerPhone` (heredados), `customerNameSnapshot`, `customerPhoneSnapshot`, `customerEmailSnapshot` | C | Sí, salvo `customerId` y condiciones de pago (`sale_payment_columns_guard`) y el estado (`sale_status_transition_guard`) | **Nada** | Sí (`saleCommandHash`) |
| `SaleOperation` | `responseSnapshot` = la venta completa (`sale.service.ts:43,100,143`, `sale-customer.ts:68,126`) | C | Sí: **sin trigger** | **Nada** | `requestHash` = sha-256 del comando sin `requestId`; incluye nombre y teléfono en crear/editar cliente |
| `SaleReturn` | `reason` | V/C (texto libre) | Sí | Nada | En el comando de la venta |
| `sale_money_operations` | `responseSnapshot`: vista de la venta (con cliente) o del cliente con cifras (`receivables.service.ts:314-435`, `sale-money.service.ts:47-57`) | C | **Solo inserción** (`append_only`, `no_truncate`) | **Nada (no se puede)** | `moneyCommandHash` = sha-256 de `{kind, resourceId, command}`; el comando lleva `reason`, `methodNote`, `reference` |
| `sale_payment_entries`, `customer_credit_entries` | `methodNote`, `reference`, `reason` | V/C (texto libre; una referencia bancaria puede identificar al cliente) | **Solo inserción** | Nada (no se puede) | En el comando |
| `customer_receipts` (abonos de Cartera) | `methodNote`, `reference` | V/C | **Solo inserción** | Nada (no se puede) | En el comando |
| `customer_opening_debts` | `note`, `voidReason` | V/C | Guard de identidad/transición | Nada | En el comando |
| `receivable_due_date_changes` | `reason` | V/C | **Solo inserción** | Nada (no se puede) | En el comando |

### 3.4 Inventario, unidades y garantías

| Tabla | Columnas | De quién | Mutable | Cierre | Hash |
| --- | --- | --- | --- | --- | --- |
| `inventory_units` | `imei1`, `imei2`, `serial`, `note` | Dispositivo; se vuelve dato del **cliente** cuando se vende (identifica su equipo) | Identidad (`imei*`, `serial`) inmutable; `note` sí | Nada | En `INVENTORY_UNIT_RECEIVE` |
| `sale_line_units` | `imei1`, `imei2`, `serial` (copia al vender) | C | **Inmutable** (`SALE_LINE_UNIT_IMMUTABLE`, sin `DELETE`) | Nada (no se puede) | — |
| `inventory_unit_events` | `reason` | V/C | **Solo inserción** | Nada (no se puede) | — |
| `warranty_claims` | `customerReason`, `outOfWarrantyReason`, `resolutionReason` | C | `customerReason` y `outOfWarrantyReason` **inmutables**; `resolutionReason` inmutable tras resolver; sin `DELETE` | Nada (no se puede) | — |
| `warranty_claim_events` | `reason` | C | **Solo inserción** | Nada (no se puede) | — |
| `compatibility_operations` `WARRANTY_CLAIM_*` | `responseSnapshot.claim` con `customerReason`, `outOfWarrantyReason`, `resolutionReason` y el historial de motivos | C | **Solo inserción** (`compatibility_receipt_immutable`) | Nada (no se puede) | sha-256 canónico de `{resourceKind, resourceId, input}`; `input` lleva los motivos |
| `compatibility_operations` de Inventario | Nombres de productos, precios, notas | V | Solo inserción | Nada | Sí |
| `inventory_movements` | `supplierName`, `supplierNote`, `reason` | P, V | **Inmutable** | Nada | En el comando |
| `inventory_batches`, `inventory_batch_rows`, `inventory_workbooks` | `plan`/`receipt`/`values`/`snapshot` (hojas importadas; pueden traer proveedor) | V/P | Sí | Nada | — |
| `item_compatibilities` | `note`, `evidenceReference`, `reviewReason` | V | Guard de identidad | Nada | Sí |
| Fotos de inventario | Imágenes en Storage | V (una foto puede mostrar a una persona) | Sí | **Se borran** (filas y archivos) | — |

### 3.5 Gastos

| Tabla | Columnas | De quién | Mutable | Cierre | Hash |
| --- | --- | --- | --- | --- | --- |
| `expenses` | `supplierName`, `description`, `paymentMethodNote`, `paymentReference`, `skipReason`, `voidReason` | P, V | Guard de transición; sin `DELETE` | Nada (no se puede) | En el comando |
| `recurring_expense_templates`, `scheduled_expense_payments` | `supplierName`, `description`, `paymentMethodNote`, `cancelReason` | P, V | Guard de identidad | Nada | En el comando |
| `expense_operations` | `responseSnapshot` = el gasto (con proveedor) | P | **Inmutable** | Nada (no se puede) | sha-256 |
| `expense_events` | `before`/`after` = el gasto completo | P | **Inmutable** | Nada (no se puede) | — |

### 3.6 Logs y eventos

| Sitio | Qué imprime | Riesgo |
| --- | --- | --- |
| `middlewares/error.middleware.ts:34` | `console.error(error)` de cualquier error no clasificado | **Alto**: un `PrismaClientValidationError` incluye la consulta con sus argumentos (nombre, teléfono, motivos) |
| `controllers/catalog.controller.ts:24`, `:74` | `console.error(error)` | Medio: mismo caso en lectura/edición de catálogos (datos del vendedor) |
| `controllers/health.controller.ts:16` | Error de la comprobación de salud | Bajo |
| `quotation-errors.ts`, `account-mail.service.ts`, `auth.service.ts`, rutas de inventario, tienda, Cartera, panel | Solo código de evento, `requestId` y código de error | Ninguno |

No hay `morgan`, `pino` ni `winston`. Los logs de Render y Vercel no se revisaron (producción).

## 4. Qué hace hoy el cierre de cuenta, paso a paso

### 4.1 Petición (`requestAccountClosure`, una transacción)

1. Reautenticación (contraseña o token de Google reciente) y confirmación `CERRAR CUENTA`.
2. `lockAccountForMoney`, después pedidos, catálogos y `users` `FOR UPDATE` (orden de cierre de Agents.md).
3. Rechaza con `ACCOUNT_ORDERS_REQUIRE_REVIEW` si hay pedidos PENDING o CONFIRMED o algún pedido sin anonimizar.
4. Vista previa de lo que queda abierto (saldos, créditos, deudas iniciales) que el vendedor confirma.
5. Catálogos inactivos; `users.closedAt`, `sessionVersion + 1`; borra `account_action_tokens`; crea `account_closure_jobs` (PENDING).

### 4.2 Limpieza (`runAccountClosureBatch`)

1. **PENDING**: recorre Storage y anota los archivos del vendedor.
2. **CLEANING**: borra esos archivos.
3. **Final** (una transacción, con `SET LOCAL app.account_closure_worker = 'on'` para pasar `guard_closed_catalog_write`):
   1. Borra fotos de inventario (`inventory_item_images`, `inventory_product_images`).
   2. Encola el logo y borra `business_profiles`.
   3. Borra `store_operations` (el trigger lo permite porque `closedAt` no es nulo).
   4. Borra `catalog_banners` y los catálogos sin pedidos; anonimiza los demás («Catálogo cerrado», contacto a `null`).
   5. `users`: correo `<id>@closed.invalid`, `passwordHash`, `googleId`, `emailVerifiedAt` y `name` a `null`, rol USER.
   6. Fase COMPLETE.
4. Los trabajos COMPLETE con más de 5 minutos se vuelven a ejecutar como reconciliación: **un paso nuevo del cierre se aplicaría también a las cuentas ya cerradas**, sin migración de datos aparte.

### 4.3 Qué deja y por qué

| Queda | Por qué |
| --- | --- |
| Fila `users` | Casi todas las tablas tienen FK `Restrict` a `users`; borrarla exigiría borrar todo lo demás |
| `customers` completos | El cierre no los incluye; además no se pueden borrar (FK `Restrict` desde `Sale`, `orders`, deudas, abonos, créditos) |
| Copias del cliente en `Sale` | El cierre no las incluye (técnicamente se podrían anonimizar: no hay trigger sobre esas columnas) |
| `SaleOperation` | El cierre no la incluye (no tiene trigger) |
| `sale_money_operations`, `sale_payment_entries`, `customer_credit_entries`, `customer_receipts`, `receivable_due_date_changes` | Solo inserción, sin excepción para cuentas cerradas |
| `warranty_claims` (motivos), `warranty_claim_events`, recibos `WARRANTY_CLAIM_*` | Inmutables, sin excepción |
| `sale_line_units` (IMEI vendidos), `inventory_unit_events` | Inmutables, sin excepción |
| `expenses`, `expense_operations`, `expense_events`, `inventory_movements` (proveedor) | Inmutables o guardados, sin excepción |
| Pedidos anonimizados y su `quotationSellerSnapshot` | Decisión ya aprobada |

## 5. Opciones de política

En todas: el cierre sigue siendo irreversible, se mantiene el orden de bloqueo y la limpieza nueva va dentro del mismo trabajo (`account_closure_jobs`), en lotes y con reintento.

### (a) Borrar todo

Borrar la cuenta completa: `users` y cada fila que cuelga de ella.

- A favor: lo más simple de explicar; no queda nada.
- En contra: hay que retirar o saltar todos los triggers de solo inserción y las FK `Restrict` (que existen para proteger la integridad del dinero). El vendedor pierde su contabilidad, que puede estar obligado a conservar (libros de comercio; confirmar con asesor). No permite reabrir ni auditar una disputa posterior. Es la migración más grande y la más peligrosa: un error en la limpieza borra dinero de otra cuenta.
- Migraciones: una que permita `DELETE` en ~15 tablas con la excepción de cuenta cerrada, o FK en `CASCADE`.
- Riesgo de despliegue: alto.

### (b) Anonimizar y conservar cifras

No se borra ninguna fila: se reemplazan los datos personales por marcadores fijos («Cliente anonimizado», `null`, IMEI → `null` o marcador) y se conservan ids, montos, fechas, cantidades y estados.

- A favor: el vendedor conserva su historial contable anónimo; no se tocan FK.
- En contra: los recibos de idempotencia (JSON) habría que reescribirlos campo por campo, frágil ante formas antiguas. Hay que abrir excepciones de `UPDATE` en tablas de solo inserción, lo que debilita su garantía. Los `requestHash` siguen ahí.
- Migraciones: excepciones de `UPDATE` limitadas a columnas de texto en ~12 funciones de trigger; IMEI `NOT NULL` en `sale_line_units` e `inventory_units` exige marcador o cambio de restricción.
- Riesgo de despliegue: medio.

### (c) Mezcla por tabla (recomendada)

| Grupo | Qué se hace al cerrar |
| --- | --- |
| Recibos de idempotencia: `SaleOperation`, `sale_money_operations`, `expense_operations`, `compatibility_operations`, `order_customer_operations` | **Borrar.** Solo sirven para repetir una petición; con la cuenta cerrada ya no hay peticiones. Igual que `store_operations` (C-7b). Se van también los `requestHash` |
| Eventos de historial cuyo único dato personal es el texto: `expense_events`, `compatibility_events` (los `WARRANTY_*` si los hay) | Borrar si la FK al recibo lo exige (`expense_events.operationId` → `expense_operations`, `Restrict`); si no, anonimizar el texto |
| Documentos con dinero: `Sale`, `SaleReturn`, `sale_payment_entries`, `customer_credit_entries`, `customer_receipts`, `customer_opening_debts`, `receivable_due_date_changes`, `expenses`, plantillas y pagos programados | **Anonimizar** solo las columnas de texto o contacto; montos, fechas, ids y estados intactos |
| `customers` | Anonimizar: `fullName` → «Cliente anonimizado», `phone` → marcador que cumpla el CHECK, resto `null`, `archivedAt` fijado |
| Garantías y unidades: `warranty_claims`, `warranty_claim_events`, `inventory_unit_events`, `sale_line_units`, `inventory_units` | Anonimizar motivos; IMEI y serial a marcador (o `null` si se relaja la restricción) |
| `inventory_movements` | Anonimizar `supplierName`, `supplierNote` |
| `inventory_batches`, `inventory_batch_rows`, `inventory_workbooks` | Borrar (hojas de trabajo, no contabilidad) |
| Pedidos | Sin cambio (ya anonimizados antes de cerrar) |

- A favor: elimina el riesgo mayor (JSON con datos completos y hashes invertibles) con `DELETE`, que ya tiene un precedente probado (C-7b). El vendedor conserva cifras. Las excepciones de `UPDATE` quedan limitadas a columnas de texto y a cuentas cerradas.
- En contra: más piezas que (a) o (b); hay que listar columna por columna qué se anonimiza.

**Convivencia con los triggers.** Cada función de guard añade al principio, como `store_operation_guard`:

```sql
IF current_setting('app.account_closure_worker', true) = 'on'
   AND EXISTS (SELECT 1 FROM users WHERE id = OLD."ownerId" AND "closedAt" IS NOT NULL) THEN
  -- DELETE permitido (recibos) o UPDATE solo si cambian únicamente las columnas de texto listadas
END IF;
```

Las dos condiciones juntas: el ajuste solo lo pone el trabajo de limpieza y la cuenta debe estar cerrada. Los triggers `no_truncate` no cambian. Las identidades (ids, montos, versiones) siguen inmutables también para el trabajo de limpieza.

**Migraciones necesarias (estimación):** una sola, `CREATE OR REPLACE FUNCTION` en ~10 funciones de guard y, si se decide `null` para IMEI, `ALTER COLUMN ... DROP NOT NULL` en `sale_line_units` e `inventory_units` (y ajustar los índices únicos de IMEI). Sin datos nuevos ni copias; `lock_timeout` 5 s.

**Riesgo de despliegue:** bajo-medio. Las funciones nuevas solo amplían permisos para el trabajo de limpieza: la API vieja funciona igual con la migración aplicada, y la API nueva sin migración falla en el paso final del trabajo (reintenta en el siguiente ciclo, sin pérdida). Orden: migración primero, después el código.

**Pruebas:** `verify-account-closure-*-postgres` ampliada: cuenta con ventas, abonos, garantías, IMEI, gastos y recibos; después del cierre, ninguna columna de la lista conserva el valor original (búsqueda por valor en todas las tablas con `jsonb`/texto), cifras idénticas, otra cuenta intacta; el trigger sigue rechazando `UPDATE`/`DELETE` sin el ajuste, con el ajuste en una cuenta abierta y en columnas no listadas; reconciliación de una cuenta cerrada antes del cambio; ensayo de la migración sobre el esquema migrado (`createMigratedSchema`).

## 6. Recibos nuevos sin datos personales (como C-7b)

Primera fase, sin migración: que los recibos nuevos guarden solo ids, estados, versiones y cantidades, y al repetir la petición la respuesta se reconstruya leyendo el recurso (como `STORE_CATEGORIES` desde C-7b).

| Recibo | Hoy | Propuesta |
| --- | --- | --- |
| `SaleOperation` (crear, editar, confirmar, entregar, cancelar, devolver, convertir pedido, cliente de la venta) | La venta completa | `{ saleId, version, status }`; la repetición devuelve la venta leída de nuevo |
| `sale_money_operations` | Vista de la venta o del cliente con cifras | `{ saleId \| customerId, receiptId?, entryIds[], allocations[{type,id,amount}] }`; se vuelve a leer la vista |
| `expense_operations` | El gasto completo | `{ expenseId, version, status }` |
| `compatibility_operations` `WARRANTY_CLAIM_*` | El reclamo con motivos | `{ claimId, version, status }` |

Coste: la repetición de una petición lee el estado **actual**, no el de entonces. Es lo aceptado en C-7b; el cliente ya maneja `idempotent: true`. Para que la API vieja y la nueva convivan, la lectura del recibo debe aceptar las dos formas (la vieja completa y la nueva reducida) hasta que se limpien las antiguas.

Una segunda fase, con migración, podría añadir un CHECK como el de `store_operations` (solo números, booleanos e ids) y limpiar los recibos antiguos de cuentas abiertas pasados N días (la ventana real de reintento es de minutos).

## 7. HMAC con secreto en lugar de `requestHash`

**Problema:** `requestHash` = sha-256 sin clave del comando. Si el comando contiene un teléfono, nombre o motivo, quien tenga la base puede probar valores candidatos y confirmar cuál es. No revela texto libre largo, pero sí teléfonos y nombres comunes.

**Propuesta:** `requestHash = "h1:" + HMAC-SHA256(REQUEST_HASH_KEY, canónico)`, con el prefijo como versión de clave.

| Aspecto | Implicación |
| --- | --- |
| Protección | Sin la clave no se puede comprobar ningún candidato. Protege ante una copia filtrada de la base, no ante quien tenga también el entorno de Render |
| Clave nueva | Variable de entorno nueva en Render que crea el dueño (yo no toco entornos). Sin la variable la API no debe arrancar |
| Recibos existentes | No se pueden convertir (no se guarda el texto original). La comparación acepta los dos formatos: `h1:` con HMAC y el antiguo sin prefijo con sha-256, como hace hoy `isSameSaleCommand` con el formato previo a 2026-11-25 |
| Rotación | Cambiar la clave invalida la comparación de recibos en curso: una repetición en esos minutos daría `IDEMPOTENCY_CONFLICT`. Mitigación: `h2:` nuevo y la clave anterior aceptada durante un día |
| Longitud | `requestHash` es `VarChar(64)` en `sale_money_operations`, `expense_operations`, `compatibility_operations` y `store_operations`: con prefijo hacen falta 67 caracteres → migración `ALTER COLUMN TYPE VARCHAR(80)` (o guardar el prefijo en otra columna). `SaleOperation` y `order_customer_operations` son `text` |
| CHECK | `store_operations` tiene un CHECK de sha-256 (64 hex): hay que cambiarlo |
| Alternativa | Si la fase 6 deja de meter datos personales en el comando hasheado (hashear solo ids y un HMAC de los campos personales), el cambio de columnas desaparece, pero el código es más complejo |

**Valoración:** útil pero secundario. Con la opción (c) los hashes de cuentas cerradas desaparecen; en cuentas abiertas el vendedor ya tiene los datos en claro en `customers`, así que el hash no expone nada que la misma base no tenga ya. El HMAC solo gana valor después de la fase 6 y de anonimizar clientes, cuando el hash sería el último rastro. Propongo dejarlo para el final.

## 8. Orden propuesto

1. **S-2, sin migración:** recibos nuevos reducidos (sección 6) y quitar los `console.error(error)` genéricos (registrar `name` y `code`).
2. **S-3, con migración:** excepciones de cierre en los triggers y limpieza del cierre según la opción elegida; acción «anonimizar cliente» para atender una solicitud de supresión sin cerrar la cuenta (reutiliza la misma limpieza por cliente).
3. **S-4, opcional:** HMAC y CHECK de forma en los recibos.

## 9. Decisiones del dueño (10/12/2026)

Respuestas a las preguntas de S-1:

1. **Política de cierre: (c), mezcla por tabla.**
   - Se borran todos los recibos de idempotencia, con sus hashes.
   - Se anonimizan los textos y los identificadores de los clientes en ventas, abonos, garantías, gastos y unidades.
   - Se conservan montos, fechas, cantidades e identificadores internos.
   - Antes de cerrar, la pantalla avisa que el cierre es irreversible. La descarga del historial llega con F5.
2. **IMEI y seriales al cerrar:** se reemplazan por un código anónimo único por fila (por ejemplo `ANON-<id corto>`). No hay que cambiar ninguna restricción.
3. **«Anonimizar cliente»: entra en S-3**, sin cerrar la cuenta.
   - Las ventas y las cifras se conservan y el cliente aparece como «Cliente anónimo».
   - Si el cliente tiene saldo pendiente en Cartera (por cobrar o a favor), la acción se bloquea hasta que el saldo esté en cero o anulado.

S-3 (migración, limpieza del cierre y anonimizar cliente) y S-4 (HMAC) son fases posteriores.

## 10. S-2: recibos nuevos sin datos personales y logs limpios (implementada, rama `s-2`)

Sin migración, sin cambios visuales. Desde S-2, cada recibo nuevo de Ventas, pagos, abonos de Cartera, Garantías y Gastos es `{ "receiptFormat": 2, … }` con solo identificadores, estados, cantidades e importes. Al repetir la operación (mismo `operationId`), la respuesta se reconstruye leyendo los recursos por id, como en C-7b: tiene la misma forma que antes y muestra el estado **actual**. Los recibos anteriores no se tocan (eso es S-3) y se siguen devolviendo tal cual. `requestHash` se calcula igual (el HMAC es S-4).

| Módulo | Antes guardaba | Ahora guarda | Al repetir |
| --- | --- | --- | --- |
| Ventas (`SaleOperation`: confirmar, entregar, cancelar, devolver, convertir pedido) | La venta completa: cliente, líneas con IMEI y serial, devoluciones con motivo, pagos con notas y referencias | `saleId`, `status`, `version` y si la respuesta llevaba pagos | La venta leída de nuevo, con o sin pagos según el recibo |
| Pagos (`sale_money_operations`: anticipo, anular, reemplazar, vincular cliente, devolver dinero) | La venta completa | `saleId` | La venta con sus pagos |
| Pagos (devolución de saldo a favor y su anulación) | `customerId`, `entryId`, saldo | Lo mismo (no tenía datos personales) | Lo guardado |
| Abonos de Cartera (abono y su anulación) | El abono con nota del método y referencia, el reparto y las cifras del cliente | `receiptId`, el reparto (tipo, id, importe) y las cifras (importes) | El abono leído de nuevo, con el reparto y las cifras guardados |
| Abonos de Cartera (deuda inicial: crear, anular, cambiar vencimiento) | La deuda con su nota y motivo; el cambio con su motivo | `openingDebtId`, saldo, saldo a favor, `changeId` | La deuda y el cambio leídos de nuevo, con el saldo guardado |
| Abonos de Cartera (vencimiento y plazo de una venta) | La venta completa | `saleId` | La venta con pagos y cambios de vencimiento |
| Abonos de Cartera (cruzar saldo a favor) | Reparto y cifras | Lo mismo (no tenía datos personales) | Lo guardado |
| Garantías (`compatibility_operations` `WARRANTY_CLAIM_*`) | El reclamo con el motivo del cliente, los de fuera de garantía y resolución y su historial | `claimId`, `status`, `version` | El reclamo con su historial |
| Gastos (`expense_operations`) | El gasto, la plantilla o el pago programado con proveedor, descripción, nota, referencia y motivos | `{ id }` en cada vista (`expense`, `voided`, `replacement`, `template`, `payment`); cantidades y categorías como estaban | Cada vista leída de nuevo |
| Inventario: recibir equipos (`INVENTORY_UNIT_RECEIVE`) | La variante, cada equipo con IMEI, serial y nota, los movimientos y los avisos de dígito de control con el IMEI | `itemId`, ids de los equipos, los movimientos (ids y cantidades) y cada aviso como equipo y posición del IMEI | Variante y equipos leídos de nuevo; el IMEI del aviso se toma del equipo |
| Inventario: acción por equipo (`INVENTORY_BUCKET_ACTION`) | La variante, los movimientos, la pérdida, los equipos (id, estado) y el equipo de reemplazo del proveedor con IMEI, serial y nota | `itemId`, movimientos, pérdida, equipos (id, estado), id del reemplazo y avisos como en la fila anterior | Variante y reemplazo leídos de nuevo |
| Inventario: convertir a equipos con IMEI (`INVENTORY_PRODUCT_CONVERT`) | La referencia y los avisos con el IMEI | `productId` y avisos como equipo y posición | Referencia leída de nuevo |

**Logs.** `utils/safe-log.ts` escribe una sola línea JSON con un evento fijo, la clase del error, un código corto (de Prisma, de Node o de la API), el método, el patrón de la ruta (`/api/sales/:id`, nunca la URL) y un id de correlación. Nunca escribe el mensaje, la pila, la consulta ni el cuerpo. Se usa en el manejador de errores de la API, que además devuelve el id en la cabecera `X-Error-Id` (el cuerpo de la respuesta no cambia), en `catalog.controller.ts` (listar y editar catálogos) y en `health.controller.ts`. Los demás `console.*` de la API ya escribían solo códigos.

Los demás recibos de Inventario no guardan IMEI ni serial y siguen igual (decisión del dueño del 10/12/2026: en S-2 entran los que los guardan).

**Fuera de S-2:** los historiales (`expense_events`, eventos de garantía y de unidades) siguen igual; los recibos y textos antiguos se limpian en S-3.

**Pruebas.**
- `test:s-2-receipts-postgres`, en PostgreSQL con todas las migraciones:
  - guardia por módulo, Inventario incluido: ningún recibo nuevo contiene los datos marcados;
  - idempotencia: cada operación de los cinco módulos, repetida, devuelve campo a campo lo que habría guardado un recibo antiguo;
  - compatibilidad: un recibo con el formato anterior responde tal cual en cada módulo;
  - logs: un error de validación real de Prisma con los datos del cliente no deja ninguno en la línea escrita.
- `src/utils/safe-log.test.ts` comprueba lo mismo a través del manejador de errores de Express.

## 11. S-3: limpieza de privacidad al cerrar y «Anonimizar cliente» (implementada, rama `s-3`)

Migración `20261211100000_privacy_cleanup` y código. Runbook: [despliegue de S-3](despliegue-s-3.md).

### 11.1 Mecanismo: ámbito de privacidad en la transacción

Los triggers de inmutabilidad (recibos, abonos, garantías, unidades, movimientos, gastos) **no cambian de cuerpo**. Se recrean con una condición `WHEN` que solo los salta cuando una operación de privacidad autorizada lo pide:

1. La operación fija, dentro de su transacción, `SET LOCAL app.privacy_scope` (en el código, `set_config(..., true)`):
   - `account:<ownerId>`: solo vale si la cuenta está cerrada (`users.closedAt` no nulo). Lo usa el trabajo de cierre.
   - `customer:<ownerId>:<customerId>`: solo vale para filas de ese cliente y una vez fijado `customers.anonymizedAt`. Lo usa «Anonimizar cliente».
2. `privacy_update_ok(tabla, OLD, NEW)` permite un UPDATE solo si, con un ámbito válido para la fila, **todas** las columnas que cambian están en la lista de esa tabla y cada una pasa a su valor anónimo (NULL, «Cliente anónimo», `ANON-<id corto>` o el IMEI anónimo). Si cambia un monto, una fecha, un estado, un id o una versión, la fila llega al cuerpo original del trigger y se rechaza como antes.
3. `privacy_delete_ok(tabla, OLD)` permite un DELETE solo de recibos de idempotencia y de los eventos que cuelgan de ellos (ámbito de cuenta), o de recibos antiguos (anteriores a S-2, `receiptFormat` distinto de 2) de recursos del propio cliente (ámbito de cliente).

**Por qué así y no otra cosa:**
- Un `SET LOCAL` muere con la transacción: no puede quedarse activo en una conexión del pool ni afectar a otra petición.
- Una variable sola no basta (cualquier código podría fijarla): por eso la base comprueba además que la cuenta esté cerrada o el cliente anonimizado, y que el cambio sea exactamente el anónimo. Un error de código no puede borrar una venta ni cambiar un importe aunque fije el ámbito.
- Desactivar triggers (`ALTER TABLE … DISABLE TRIGGER`, `session_replication_role`) exige privilegios de dueño, bloquea la tabla y desprotege a todas las cuentas mientras dura.
- Ninguna restricción `UNIQUE` ni `CHECK` cambia, y no se copia ningún dato.

**Valores anónimos** (deterministas: repetir la limpieza escribe lo mismo):

| Dato | Valor |
| --- | --- |
| Nombre del cliente (ficha y copias) | `Cliente anónimo` |
| Teléfono de la ficha | `ANON-<8 primeros caracteres del id>` (la columna es obligatoria) |
| Textos opcionales (correo, dirección, notas, motivos, referencias, proveedores) | NULL si lo admite la columna; si no, `ANON-<id corto>` |
| Serial | `ANON-<uuid sin guiones>`: único por fila y cabe en el CHECK |
| IMEI | `00` y 14 dígitos: un número derivado del id y de la ranura más un desplazamiento. El CHECK exige 14 a 16 dígitos, así que `ANON-` no cabe; `00` es el identificador de IMEI de prueba, que ningún teléfono real lleva. El IMEI es único por dueño en cada ranura y entre ranuras: si el código del desplazamiento 0 ya lo tiene otra unidad del dueño, se prueba el siguiente (sondeo lineal, `privacy_imei_free`, una fila por sentencia), así que **el cierre nunca se atasca por un choque**. La base solo acepta un código a menos de 1.000.000 pasos del número derivado de esa unidad y ranura |

### 11.2 Cierre de cuenta: fase de privacidad

El trabajo de cierre (cada 30 s, una cuenta por vuelta) ejecuta, antes de su limpieza final, `runAccountPrivacyBatch`: en una transacción toma el bloqueo de dinero de la cuenta, fija el ámbito de cuenta y aplica cada paso sobre como mucho 200 filas. Si cambió algo, confirma y sigue en la vuelta siguiente; cuando no queda nada, hace la limpieza final de siempre. Cada paso elige solo lo que aún no es anónimo, así que la fase:
- se puede cortar en cualquier punto (un lote es todo o nada) y retomar;
- corre también en las cuentas cerradas **antes** de S-3: la reconciliación periódica vuelve a pasar por los trabajos `COMPLETE`.

**Recibos que se borran (con sus hashes):** `"SaleOperation"`, `sale_money_operations`, `order_customer_operations`, `expense_operations` con `expense_events`, `compatibility_operations` (Compatibilidades, Garantías e Inventario) con `compatibility_events`, `inventory_batch_chunk_receipts`, `inventory_workbook_saves` e `inventory_workbooks`. Los eventos van antes que su recibo, y un recibo solo se borra cuando ya no le quedan eventos.

**Columnas que se anonimizan:**

| Tabla | Columnas |
| --- | --- |
| `customers` | `fullName`, `phone`, `email`, `address`, `notes` (queda archivado y con `anonymizedAt`) |
| `"Sale"` | `customerName`, `customerPhone`, `customerNameSnapshot`, `customerPhoneSnapshot`, `customerEmailSnapshot` |
| `"SaleLine"` | `discountReason` |
| `"SaleReturn"` | `reason` |
| `sale_payment_entries`, `customer_credit_entries` | `methodNote`, `reference`, `reason` |
| `customer_receipts` | `methodNote`, `reference` |
| `customer_opening_debts` | `note`, `voidReason` |
| `receivable_due_date_changes` | `reason` |
| `warranty_claims` | `customerReason`, `outOfWarrantyReason`, `resolutionReason` |
| `warranty_claim_events`, `inventory_unit_events` | `reason` |
| `expenses` | `supplierName`, `paymentReference`, `paymentMethodNote`, `description`, `skipReason`, `voidReason` |
| `scheduled_expense_payments` | `supplierName`, `paymentMethodNote`, `description`, `cancelReason` |
| `recurring_expense_templates` | `supplierName`, `paymentMethodNote`, `description` |
| `inventory_movements` | `reason` (todos, también los manuales del vendedor), `supplierName`, `supplierNote` |
| `item_compatibilities` | `note`, `reviewReason`, `evidenceReference` |
| `inventory_units` | `imei1`, `imei2`, `serial`, `note` |
| `sale_line_units` | `imei1`, `imei2`, `serial` (las mismas que su unidad) |
| `inventory_batches` | `plan`, `receipt`, `reason`, `inputHash`, `planHash` |
| `inventory_batch_rows` | `values` (la fila de la hoja importada) |

Los pedidos no entran en esta fase: el cierre ya exige resolverlos y revisar la anonimización de los completados y cancelados antes de cerrar (sin cambios).

**Se conservan:** importes, fechas, cantidades, estados, versiones e ids internos. Desde la decisión del dueño del 10/12/2026, el texto libre del propio vendedor (descripciones de gastos, motivos de omitir, anular o cancelar, motivos de los movimientos manuales, notas de compatibilidades) **también se anonimiza al cerrar**; los nombres y descripciones de los productos del inventario y la categoría de cada gasto se conservan (son el catálogo, no notas). Al anonimizar un solo cliente, esos textos del vendedor se conservan.

### 11.3 «Anonimizar cliente»

- `GET /api/customers/:id/anonymization`: vista previa de solo lectura (saldo que debe, a favor y por cobrar de pedidos; pedidos y ventas abiertos; motivos de bloqueo).
- `POST /api/customers/:id/anonymize` con `{ "confirmation": "ANONIMIZAR" }` (cuerpo estricto). Solo el dueño: otro recibe 404.
- **Bloqueos (409):** `CUSTOMER_HAS_BALANCE` si debe, tiene saldo a favor o saldo por cobrar de pedidos (con las cifras en `details`), y `CUSTOMER_HAS_OPEN_DOCUMENTS` si tiene pedidos pendientes o confirmados o ventas en borrador o confirmadas: esos documentos volverían a copiar sus datos al avanzar (aceptado por el dueño el 10/12/2026).
- **Orden de bloqueo:** bloqueo de dinero de la cuenta → pedidos → cliente → ventas → reclamos, cada uno `FOR UPDATE` por id.
- **Qué anonimiza:** la ficha (queda archivada) y sus copias en pedidos, ventas (nombre, teléfono, correo, motivo de descuento, motivo de devolución), abonos, pagos y saldo a favor (nota, referencia, motivo), deudas iniciales, cambios de vencimiento, reclamos de garantía y sus eventos, eventos de unidades y movimientos de sus ventas y garantías. Borra sus recibos antiguos (anteriores a S-2) y los de pedido-cliente; los recibos de S-2 no tienen datos personales y se quedan.
- **Registro:** `customer_privacy_events` (`customerId` único, `ownerId`, `actorId`, `createdAt`), sin datos personales; no se puede cambiar ni borrar.
- **Idempotente:** repetirla devuelve `idempotent: true` y no escribe nada.
- **No se edita ni se reactiva:** el trigger `customer_privacy_guard` lo impide en la base, y la API responde 409 `CUSTOMER_ANONYMIZED` con un mensaje en español. Una compra nueva con el mismo teléfono crea otro cliente (la ficha anónima ya no tiene ese teléfono).
- **Panel:** en la ficha del cliente de Cartera, al final. Con saldo o documentos abiertos, el botón está deshabilitado con el motivo y las cifras. Sin ellos, muestra el aviso (irreversible, qué se conserva) y pide escribir ANONIMIZAR. Con una API anterior (404) la sección no aparece.

### 11.4 IMEI de los equipos vendidos a un cliente anonimizado: se conservan

**Decisión del dueño (10/12/2026): opción A.** «Anonimizar cliente» **no** toca el IMEI ni el serial de los equipos que se le vendieron (al cerrar la cuenta sí se anonimizan todos). El ámbito de cliente no puede cambiarlos: la base solo lo permite con el ámbito de cuenta. Opciones que se valoraron:

| Opción | A favor | En contra |
| --- | --- | --- |
| **A. Conservarlos** | Garantías y devoluciones siguen funcionando: el IMEI identifica el equipo que vuelve. Sirve contra fraude (equipo robado, cambio de equipo en garantía). El IMEI identifica un aparato, no a una persona, una vez quitado el nombre y el teléfono. | Quien tenga el teléfono físico y acceso a la cuenta podría relacionarlo con una venta de cierta fecha. |
| **B. Pasarlos a ANON** | No queda ningún identificador ligado a esa venta. | La garantía de ese equipo deja de poder verificarse. Hay que ampliar la excepción de la base al ámbito de cliente, y decidir qué pasa con un equipo vendido, devuelto y vuelto a vender a otro cliente (su IMEI es del equipo, no de la venta). |

El dueño aceptó además (10/12/2026) el bloqueo por documentos abiertos y que «Anonimizar cliente» no borre los recibos de S-2 (no tienen datos personales).

### 11.5 Regla para tablas nuevas

Toda tabla nueva con datos personales (por ejemplo, las de F4) debe entrar en la fase de privacidad del cierre (`ACCOUNT_PRIVACY_STEPS`), en «Anonimizar cliente» y en las listas de `privacy_update_ok` / `privacy_delete_ok` de una migración nueva. La regla está en `Agents.md`. `test:s-3-migration-postgres` busca los datos marcados en **todas** las tablas después de la limpieza; para que cubra una tabla nueva, hay que sembrarla en `src/scripts/privacy-fixture.ts`.

### 11.6 Servicio técnico (F4-1)

Migración `20261215100000_service_orders`, aplicada en producción por el dueño y publicada (`9a7f69c`, 16/12/2026). Amplía `privacy_update_ok` con las tablas inmutables nuevas; el resto del mecanismo no cambia.

| Tabla | Columnas | Al cerrar la cuenta | «Anonimizar cliente» |
| --- | --- | --- | --- |
| `service_orders` | `customerNameSnapshot` | `Cliente anónimo` | Igual |
| | `customerPhoneSnapshot`, `unlockSecret` | NULL | NULL |
| | `deviceImei`, `deviceSerial` | Código anónimo, como en las unidades | **NULL** |
| | `reportedFault`, `intakeNotes`, `accessoriesNote`, `workDescription`, `approvalNote`, `cancelReason`, `warrantyNote`, `outOfWarrantyReason` | `ANON-<id corto>` | Igual |
| | `sellerNameSnapshot`, `sellerPhoneSnapshot`, `sellerAddressSnapshot`, `sellerNitSnapshot`, `termsSnapshot` | NULL | Se conservan: son del negocio |
| `service_order_events` | `reason` | `ANON-<id corto>` | Igual |
| | `changes` (F4-2b: correcciones de la recepción) | Nombres de los campos, sin valores | Igual |
| `service_order_notes` | `body` | `ANON-<id corto>` | Igual |
| `service_order_costs` | `restockReason` | `ANON-<id corto>` | Igual |
| | `colleagueName` | `ANON-<id corto>` | Se conserva: es de un tercero |
| `service_order_photos` | Fila y archivo | Se borran | Se borran (el archivo, por la cola de limpieza) |
| `service_settings` | Toda la fila | Se borra | No aplica |
| `inventory_movements` (origen `SERVICE_ORDER`) | `reason` | Ya cubierto | `ANON-<id corto>` |

Marca, modelo, color, estado físico, lista de revisión, importes, fechas y estados se conservan.

**Decisión del dueño (15/12/2026): «Anonimizar cliente» borra el IMEI y el serial de los equipos que el cliente trajo a reparar.** Es lo contrario de 11.4, que sigue vigente para los equipos **vendidos**: un equipo reparado nunca fue de la tienda. La base solo admite el cambio en `service_orders`, no en `inventory_units` ni en `sale_line_units`.

- **Bloqueo:** con órdenes sin terminar responde `CUSTOMER_HAS_OPEN_DOCUMENTS` (`openServiceOrders` en la vista previa).
- **Aviso, no bloqueo:** `activeServiceWarranties` lista las reparaciones entregadas que siguen en garantía, con su número y último día. La ficha dice que después no se podrá comprobar por IMEI.
- **Alcance:** las órdenes del cliente y las de un reclamo de garantía sobre sus ventas.
- **Textos (F4-4):** «Anonimizar cliente» y la pantalla de cierre explican qué se borra de las órdenes de servicio.

### 11.7 Servicio técnico (F4-6)

Migración `20261218100000_service_products_colleague`, aplicada en producción por el dueño y publicada (`d3f733c`, 17/12/2026) ([runbook](despliegue-f4-6.md)). **Decisión del dueño (17/12/2026):** «Anonimizar cliente» conserva el IMEI y el serial de un equipo abandonado.

| Dato | Al cerrar la cuenta | «Anonimizar cliente» |
| --- | --- | --- |
| `service_order_costs.colleagueName` | `ANON-<id corto>` | Se conserva: es de un tercero |
| `service_order_costs.colleagueNote` | `ANON-<id corto>` | Igual: puede describir el equipo del cliente |
| `service_order_costs.discountReason` (motivo de una rebaja) | `ANON-<id corto>` | Igual |
| `deviceImei` y `deviceSerial` de una orden **abandonada** | Código anónimo | **Se conservan** |
| `deviceImei` y `deviceSerial` de las demás órdenes | Código anónimo | NULL, como en 11.6 |

**Equipos abandonados.** Desde que el dueño confirma el abandono, el equipo es del negocio, pase o no a inventario. Su IMEI ya no identifica algo del cliente, así que se aplica la regla de los equipos propios (11.4). Nombre, teléfono, falla, notas, fotos y contraseña se borran igual. Si el equipo pasó a inventario, su unidad tampoco cambia con «Anonimizar cliente», y el cierre de cuenta la anonimiza como a las demás.

`test:s-3-migration-postgres`, `test:f4-6-migration-postgres` y `test:service-extras-postgres` lo comprueban con datos sembrados.

### 11.8 Compras y proveedores (F2c-1)

Migración `20261222100000_purchases`, en la rama `f2c-1`, **pendiente de que la aplique el dueño** ([runbook](despliegue-f2c-1.md), [contrato, 9](purchases-contract.md#9-privacidad-cierre-de-cuenta-y-copia-de-seguridad)). Un proveedor puede ser una persona natural.

| Dato | Al cerrar la cuenta |
| --- | --- |
| `suppliers.name` y `"normalizedKey"` | `ANON-<id>` (`privacy_serial`: el nombre es único por cuenta) |
| `suppliers.phone` y `note` | NULL |
| `purchases`: `supplierNameSnapshot`, `invoiceReference`, `note`, `paidMethodNote` y `voidReason` | `ANON-<id corto>` |
| `supplier_payments`: `methodNote`, `reference` y `reason` | `ANON-<id corto>` |
| `supplier_opening_debts`: `note` y `voidReason` | `ANON-<id corto>` |
| `purchase_operations` (recibos) | Se borran |

Las tablas inmutables (`purchases`, `supplier_payments` y `supplier_opening_debts`) admiten el cambio en `privacy_update_ok`, y `purchase_operations` el borrado en `privacy_delete_ok`. Las líneas, los equipos de una línea, las partes de un abono y proveedor ↔ variante no guardan datos personales. «Anonimizar cliente» no aplica: un proveedor no es un cliente. `test:s-3-migration-postgres` lo comprueba con las compras del *fixture* (`purchase-fixture.ts`).
