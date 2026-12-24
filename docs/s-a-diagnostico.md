# Diagnóstico A-0: a quién pertenecen hoy los datos

Fecha: 23/12/2026. Rama `a-0`, sobre `main` en `05fd3f5`. Solo documentos: no cambia código, migraciones ni producción.
Sirve de base al [contrato de Negocio, miembros, roles y módulos](business-contract.md).

## 1. Resumen

Hoy **la persona y el negocio son lo mismo**: el id del usuario es la llave de todos los datos. Cuadra bien (la base rechaza los cruces entre cuentas), pero no hay lugar para un empleado.

| Qué | Cuánto |
|---|---|
| Tablas (sin la de Prisma) | 79, en 64 migraciones |
| Con el dueño en la propia fila | 66: 64 son datos del negocio y 2 de la cuenta |
| Sin dueño en la fila (se llega por otra tabla) | 13 |
| FK | 205; 104 compuestas, 84 de ellas con el dueño |
| FK de propiedad hacia `users` | 42 de datos del negocio y 2 de la cuenta |
| FK de autor hacia `users` | 23, en 17 tablas |
| CHECK que exigen que el autor **sea** el dueño | 7 |
| Funciones de la base que miran si la cuenta está cerrada | 5 |
| Archivos de la API que usan `ownerId` o `userId` | 86 de 209 (sin pruebas ni scripts) |
| Escrituras que ponen al dueño como autor | 95, en 18 archivos |
| Endpoints | 285 |
| Endpoints que miran algo más que «hay sesión» | 4, los de `/admin` |

**Lo que condiciona el diseño:**
1. **El aislamiento ya está bien hecho y vale la pena conservarlo.** Si el negocio propio usa el mismo id que su usuario, no cambia ninguna fila, ninguna FK compuesta, ningún recibo, ningún bloqueo ni ninguna ruta de fotos. Solo cambia a qué tabla apuntan 42 FK.
2. **El sistema registra «quién» en 23 columnas, pero siempre escribe al dueño.** En otras 22 tablas, entre ellas ventas, pagos, abonos y gastos, no lo registra.
3. **No existe ningún permiso.** Quien tenga sesión puede hacer los 285 endpoints, salvo los 4 de plataforma. Invitar a alguien antes de tener permisos sería darle todo.
4. **Los costos y la utilidad salen en muchas respuestas** (45 archivos de la API los tocan). Ocultarlos en la pantalla no basta.

## 2. Alcance y método

- El esquema se leyó de una base PostgreSQL 17 local y desechable con las 64 migraciones de `main` aplicadas, no solo de `schema.prisma`: los CHECK, triggers y funciones viven en el SQL.
- Los endpoints se sacaron de la aplicación montada en memoria, no de una búsqueda de texto.
- No se leyó `.env` ni se consultó producción. Las cifras de producción de este documento vienen de documentos anteriores.

## 3. Tablas por grupo

«Dueño» es la columna de propiedad. «Comp.» son las FK compuestas con dueño que salen de la tabla. «Autor» son las columnas que hoy guardan a una persona.

### 3.1 Cuenta y sesión (4 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `users` | — | 0 | — | 0 |
| `account_action_tokens` | `userId` | 0 | — | 0 |
| `account_closure_jobs` | `userId` | 0 | — | 0 |
| `email_delivery_budgets` | — | 0 | — | 0 |

**Riesgo:** Se quedan con la **persona**: no pasan al negocio. El cierre mezcla hoy persona y negocio en un solo trabajo.

### 3.2 Negocio y tienda (6 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `business_profiles` | `ownerId` | 0 | — | 0 |
| `catalogs` | `userId` | 0 | — | 1 |
| `catalog_banners` | — | 0 | — | 1 |
| `store_category_settings` | `ownerId` | 1 | — | 0 |
| `store_operations` | `ownerId` | 0 | — | 1 |
| `product_image_cleanup_tasks` | — | 0 | — | 0 |

**Riesgo:** `catalogs` borra en cascada con el usuario. Las rutas de fotos llevan el id del dueño. La tienda pública no tiene sesión: el módulo apagado lo tiene que mirar la lectura pública.

### 3.3 Pedidos (4 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `orders` | — | 0 | — | 1 |
| `order_items` | — | 0 | — | 2 |
| `order_deletion_markers` | — | 0 | — | 0 |
| `order_customer_operations` | `ownerId` | 1 | — | 0 |

**Riesgo:** `orders` no tiene dueño: se llega por `catalogs`. Toda consulta nueva tiene que pasar por ahí.

### 3.4 Clientes (2 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `customers` | `ownerId` | 0 | — | 1 |
| `customer_privacy_events` | `ownerId` | 1 | `actorId` | 2 |

**Riesgo:** Un CHECK exige que quien anonimiza sea el dueño.

### 3.5 Ventas y garantías (9 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `Sale` | `userId` | 1 | — | 5 |
| `SaleLine` | — | 0 | — | 2 |
| `SaleOperation` | `userId` | 0 | — | 0 |
| `SaleReturn` | `userId` | 0 | — | 0 |
| `SaleReturnLine` | — | 0 | — | 2 |
| `sale_line_units` | `ownerId` | 2 | — | 3 |
| `sale_line_warranties` | `ownerId` | 3 | — | 2 |
| `warranty_claims` | `ownerId` | 2 | `openedById`, `resolvedById` | 5 |
| `warranty_claim_events` | `ownerId` | 1 | `actorId` | 4 |

**Riesgo:** La venta no guarda quién la hizo. Un recibo repetido devuelve la respuesta aunque a la persona le hayan quitado el permiso, si el permiso no se mira antes.

### 3.6 Pagos y Cartera (7 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `sale_payment_entries` | `ownerId` | 4 | — | 6 |
| `sale_money_operations` | `ownerId` | 0 | — | 3 |
| `customer_credit_entries` | `ownerId` | 3 | — | 5 |
| `customer_receipts` | `ownerId` | 2 | — | 5 |
| `customer_opening_debts` | `ownerId` | 1 | — | 5 |
| `receivable_due_date_changes` | `ownerId` | 2 | — | 4 |
| `receivable_settings` | `ownerId` | 0 | — | 1 |

**Riesgo:** Libros inmutables y sin autor. Es donde más importa saber quién recibió la plata.

### 3.7 Inventario (14 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `inventory_categories` | `ownerId` | 0 | — | 0 |
| `inventory_products` | `ownerId` | 1 | — | 4 |
| `inventory_items` | `userId` | 1 | — | 4 |
| `item_commercial_terms` | `userId` | 1 | — | 2 |
| `InventoryItemImage` | — | 0 | — | 0 |
| `inventory_product_images` | `ownerId` | 1 | — | 1 |
| `inventory_movements` | — | 0 | `actorUserId` | 8 |
| `inventory_units` | `ownerId` | 1 | — | 4 |
| `inventory_unit_events` | `ownerId` | 2 | `actorId` | 4 |
| `inventory_batches` | `userId` | 0 | — | 0 |
| `inventory_batch_rows` | — | 0 | — | 0 |
| `inventory_batch_chunk_receipts` | — | 0 | — | 0 |
| `inventory_workbooks` | `userId` | 0 | — | 0 |
| `inventory_workbook_saves` | `userId` | 0 | — | 0 |

**Riesgo:** `inventory_movements` es la tabla más grande y no tiene dueño: su autor no lo comprueba ninguna FK compuesta. `inventory_items` borra en cascada con el usuario.

### 3.8 Compatibilidades (8 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `device_brands` | `ownerId` | 0 | `createdById`, `updatedById` | 2 |
| `device_brand_names` | `ownerId` | 1 | — | 2 |
| `device_models` | `ownerId` | 1 | `createdById`, `updatedById` | 3 |
| `device_model_names` | `ownerId` | 1 | — | 3 |
| `compatibility_sets` | `ownerId` | 1 | `createdById`, `updatedById` | 2 |
| `item_compatibilities` | `ownerId` | 2 | `createdById`, `updatedById`, `verifiedById` | 2 |
| `compatibility_operations` | `ownerId` | 0 | — | 3 |
| `compatibility_events` | `ownerId` | 2 | `actorId` | 2 |

**Riesgo:** Seis CHECK exigen que el autor **sea** el dueño: un empleado no podría crear ni una marca. `compatibility_operations` es también el recibo de Inventario y Garantías.

### 3.9 Servicio técnico (6 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `service_settings` | `ownerId` | 0 | — | 1 |
| `service_orders` | `ownerId` | 7 | `createdById` | 11 |
| `service_order_events` | `ownerId` | 1 | `actorId` | 4 |
| `service_order_notes` | `ownerId` | 1 | `authorId` | 4 |
| `service_order_costs` | `ownerId` | 2 | `createdById` | 4 |
| `service_order_photos` | `ownerId` | 1 | `createdById` | 1 |

**Riesgo:** Ya guarda autor. La contraseña del equipo del cliente la vería cualquiera con sesión: necesita permiso y registro. La numeración es por dueño.

### 3.10 Compras y proveedores (13 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `suppliers` | `ownerId` | 0 | — | 0 |
| `supplier_items` | `ownerId` | 2 | — | 0 |
| `purchases` | `ownerId` | 1 | `actorUserId` | 6 |
| `purchase_lines` | `ownerId` | 2 | — | 3 |
| `purchase_line_units` | `ownerId` | 1 | — | 3 |
| `purchase_operations` | `ownerId` | 0 | — | 3 |
| `supplier_opening_debts` | `ownerId` | 1 | — | 5 |
| `supplier_payments` | `ownerId` | 5 | — | 6 |
| `supplier_payment_allocations` | `ownerId` | 4 | — | 3 |
| `supplier_returns` | `ownerId` | 2 | `actorUserId` | 5 |
| `supplier_return_lines` | `ownerId` | 2 | — | 3 |
| `supplier_return_units` | `ownerId` | 1 | — | 3 |
| `supplier_credit_entries` | `ownerId` | 3 | — | 3 |

**Riesgo:** Son costos en casi todas sus columnas: quien no ve costos no puede usar el módulo.

### 3.11 Gastos (6 tablas)

| Tabla | Dueño | Comp. | Autor hoy | Triggers |
|---|---|---|---|---|
| `expense_categories` | `ownerId` | 0 | — | 1 |
| `expenses` | `ownerId` | 4 | — | 3 |
| `expense_operations` | `ownerId` | 0 | — | 2 |
| `expense_events` | `ownerId` | 1 | — | 2 |
| `recurring_expense_templates` | `ownerId` | 1 | — | 1 |
| `scheduled_expense_payments` | `ownerId` | 3 | — | 3 |

**Riesgo:** Sin autor. `POST /expenses/scheduled/sync` escribe al abrir la pantalla: un contador de solo lectura no podría abrirla tal como está.

Dos detalles de la tabla `inventory_items`: guarda además `archivedById`, un autor **sin** FK. Y dos FK de propiedad borran en cascada (`catalogs` e `inventory_items`); el código no borra usuarios nunca, pero la cascada debe pasar a RESTRICT al cambiar la FK.

## 4. Claves foráneas

### 4.1 Compuestas con el dueño (84)

Entre paréntesis, las columnas además del dueño. Cada una impide que una fila de un negocio apunte a otra de otro. **Ninguna cambia.**

| Tabla | N.º | Apunta a |
|---|---|---|
| `Sale` | 1 | customers (customerId) |
| `compatibility_events` | 2 | compatibility_operations (operationId); compatibility_sets (setId) |
| `compatibility_sets` | 1 | inventory_items (inventoryItemId) |
| `customer_credit_entries` | 3 | Sale (saleId); customers (customerId); service_orders (serviceOrderId) |
| `customer_opening_debts` | 1 | customers (customerId) |
| `customer_privacy_events` | 1 | customers (customerId) |
| `customer_receipts` | 2 | Sale (targetSaleId); customers (customerId) |
| `device_brand_names` | 1 | device_brands (brandId) |
| `device_model_names` | 1 | device_models (modelId, brandId) |
| `device_models` | 1 | device_brands (brandId) |
| `expense_events` | 1 | expense_operations (operationId) |
| `expenses` | 4 | expense_categories (categoryId); expenses (replacesExpenseId); recurring_expense_templates (templateId); scheduled_expense_payments (scheduledPaymentId) |
| `inventory_items` | 1 | inventory_products (productId) |
| `inventory_product_images` | 1 | inventory_products (productId) |
| `inventory_products` | 1 | inventory_categories (categoryId) |
| `inventory_unit_events` | 2 | Sale (saleId); inventory_units (unitId) |
| `inventory_units` | 1 | inventory_items (itemId) |
| `item_commercial_terms` | 1 | inventory_items (itemId) |
| `item_compatibilities` | 2 | compatibility_sets (setId); device_models (modelId) |
| `order_customer_operations` | 1 | customers (customerId) |
| `purchase_line_units` | 1 | purchase_lines (lineId, itemId) |
| `purchase_lines` | 2 | inventory_items (itemId); purchases (purchaseId, supplierId, purchasedOn) |
| `purchases` | 1 | suppliers (supplierId) |
| `receivable_due_date_changes` | 2 | Sale (saleId); customer_opening_debts (openingDebtId) |
| `recurring_expense_templates` | 1 | expense_categories (categoryId) |
| `sale_line_units` | 2 | Sale (saleId); inventory_units (unitId) |
| `sale_line_warranties` | 3 | Sale (saleId); sale_line_warranties (replacesWarrantyId); warranty_claims (claimId) |
| `sale_payment_entries` | 4 | Sale (saleId); customer_credit_entries (creditEntryId); customer_opening_debts (openingDebtId); customer_receipts (receiptId) |
| `scheduled_expense_payments` | 3 | expense_categories (categoryId); expenses (paidExpenseId); recurring_expense_templates (templateId) |
| `service_order_costs` | 2 | inventory_items (itemId); service_orders (orderId) |
| `service_order_events` | 1 | service_orders (orderId) |
| `service_order_notes` | 1 | service_orders (orderId) |
| `service_order_photos` | 1 | service_orders (orderId) |
| `service_orders` | 7 | customers (customerId); device_brands (deviceBrandId); device_models (deviceModelId, deviceBrandId); inventory_items (stockItemId); inventory_units (stockUnitId); service_orders (originOrderId); warranty_claims (warrantyClaimId) |
| `store_category_settings` | 1 | inventory_categories (categoryId) |
| `supplier_credit_entries` | 3 | supplier_payments (paymentId, supplierId); supplier_returns (returnId, supplierId); suppliers (supplierId) |
| `supplier_items` | 2 | inventory_items (itemId); suppliers (supplierId) |
| `supplier_opening_debts` | 1 | suppliers (supplierId) |
| `supplier_payment_allocations` | 4 | purchases (purchaseId, supplierId); supplier_opening_debts (openingDebtId, supplierId); supplier_payments (paymentId, supplierId); suppliers (supplierId) |
| `supplier_payments` | 5 | purchases (targetPurchaseId, supplierId); supplier_opening_debts (targetOpeningDebtId, supplierId); supplier_payments (reversesPaymentId, supplierId); supplier_returns (supplierReturnId, supplierId); suppliers (supplierId) |
| `supplier_return_lines` | 2 | inventory_items (itemId); supplier_returns (returnId) |
| `supplier_return_units` | 1 | supplier_return_lines (lineId, itemId) |
| `supplier_returns` | 2 | purchases (purchaseId, supplierId); suppliers (supplierId) |
| `warranty_claim_events` | 1 | warranty_claims (claimId) |
| `warranty_claims` | 2 | Sale (saleId); sale_line_warranties (warrantyId) |

### 4.2 Compuestas sin el dueño (20)

Atan una fila con otra de la misma venta, compra, variante o cliente. El dueño queda comprobado por el camino. Tampoco cambian.

| Tabla | Apunta a | Columnas |
|---|---|---|
| `customer_credit_entries` | customer_opening_debts | openingDebtId,customerId |
| `customer_credit_entries` | customer_credit_entries | reversesEntryId,customerId |
| `customer_receipts` | customer_opening_debts | targetOpeningDebtId,customerId |
| `inventory_movements` | inventory_batch_rows | batchId,batchRowId |
| `inventory_movements` | purchase_lines | purchaseLineId,purchaseId,itemId |
| `inventory_movements` | service_order_costs | serviceOrderCostId,serviceOrderId |
| `inventory_movements` | supplier_return_lines | supplierReturnLineId,supplierReturnId,itemId |
| `inventory_movements` | inventory_units | unitId,itemId |
| `purchase_line_units` | inventory_units | unitId,itemId |
| `sale_line_units` | SaleLine | saleId,itemId |
| `sale_line_units` | inventory_units | unitId,itemId |
| `sale_line_warranties` | SaleLine | saleId,itemId |
| `sale_line_warranties` | inventory_units | unitId,itemId |
| `sale_payment_entries` | sale_payment_entries | reversesEntryId,openingDebtId |
| `sale_payment_entries` | sale_payment_entries | reversesEntryId,saleId |
| `supplier_return_lines` | purchase_lines | purchaseLineId,purchaseId,itemId |
| `supplier_return_units` | inventory_units | unitId,itemId |
| `warranty_claims` | inventory_units | replacementUnitId,itemId |
| `warranty_claims` | SaleLine | saleId,itemId |
| `warranty_claims` | inventory_units | unitId,itemId |

### 4.3 Dónde la base no cierra el paso hoy

Con dueño en las dos filas, pero la FK mira solo el id:

| Tabla | Apunta a | Qué falta |
|---|---|---|
| `SaleOperation` | `Sale` | Un recibo de un dueño podría apuntar a la venta de otro. |
| `SaleReturn` | `Sale` | Lo mismo con una devolución. |
| `sale_line_units` | `SaleReturn` | La unidad devuelta. |

Además, `inventory_movements` no tiene dueño, así que nada comprueba que su autor sea del negocio; solo el trigger de los lotes de Excel lo mira. Hoy no es un problema porque el código siempre filtra por dueño y el autor siempre es el dueño. **Con empleados sí importa:** en el ensayo, la base aceptó un movimiento cuyo autor no era miembro. El borrador lo corrige en el trigger ([contrato, 13](business-contract.md#13-plan-de-migración)).

### 4.4 Reglas que impedirían escribir a un empleado

| Regla | Tabla |
|---|---|
| CHECK `compatibility_review_valid` | `item_compatibilities` |
| CHECK `item_compatibilities_version_actor` | `item_compatibilities` |
| CHECK `compatibility_event_valid` | `compatibility_events` |
| CHECK `device_brands_version_actor` | `device_brands` |
| CHECK `device_models_version_actor` | `device_models` |
| CHECK `compatibility_sets_version_actor` | `compatibility_sets` |
| CHECK `customer_privacy_events_valid_check` | `customer_privacy_events` |
| Trigger `inventory_movement_audit` | `inventory_movements` (lotes de Excel) |

## 5. API: quién filtra por dueño

| Carpeta | Archivos | Usan el dueño |
|---|---|---|
| `repositories` | 38 | 35 |
| `services` | 86 | 35 |
| `controllers` | 15 | 5 |
| `routes` | 25 | 6 |
| `middlewares` | 4 | 1 |
| Otros (utilidades, esquemas y tipos) | 41 | 4 |

El dueño entra siempre por `req.user.id` (73 usos en 30 archivos) y baja como primer argumento. **Es un solo punto de entrada:** si `authenticate` pone ahí el id del negocio activo, los repositorios filtran por negocio sin cambiar una línea. Usos por archivo (líneas con `ownerId` o `userId`):

| Grupo | Archivos | Líneas | Detalle |
|---|---|---|---|
| Inventario y compatibilidades | 12 | 742 | `inventory-v2.repository.ts` 349, `item-compatibilities.repository.ts` 125, `compatibility.repository.ts` 81, `inventory-import.repository.ts` 79, `inventory-batch.service.ts` 49, `inventory.repository.ts` 30, `inventory-units.ts` 10, `inventory-publication.service.ts` 10, `inventory-export.service.ts` 4, `storage.service.ts` 2, `draft-cost.ts` 2, `product-image-cleanup.repository.ts` 1 |
| Ventas y garantías | 9 | 325 | `sale.service.ts` 93, `sale-money.service.ts` 61, `warranty.service.ts` 59, `sale-payment.ts` 38, `service-order-warranty.ts` 24, `sale-customer.ts` 24, `sale-units.ts` 21, `customer-sales.repository.ts` 3, `customer-sales.service.ts` 2 |
| Servicio técnico | 8 | 279 | `service-order.service.ts` 202, `service-order-charge.ts` 27, `service-order-stock.ts` 17, `service-order-parts.ts` 14, `service-order-products.ts` 10, `service-secret.ts` 5, `service-order-colleague.ts` 3, `service-order-pending.ts` 1 |
| Clientes y Cartera | 6 | 271 | `receivables.service.ts` 166, `customer-privacy.service.ts` 38, `order-customer.repository.ts` 27, `customer.repository.ts` 26, `customer.service.ts` 8, `order-customer.service.ts` 6 |
| Compras | 5 | 254 | `payables.repository.ts` 82, `purchase.repository.ts` 76, `supplier-returns.repository.ts` 66, `purchase-void.ts` 22, `purchase-core.ts` 8 |
| Tienda, negocio y pedidos | 16 | 186 | `owner-store.repository.ts` 49, `public-store.repository.ts` 22, `business-profile.repository.ts` 19, `catalog-banner.repository.ts` 18, `catalog-deletion.repository.ts` 13, `order.repository.ts` 12, `order-privacy.repository.ts` 9, `catalog.repository.ts` 9, `catalog-banner.service.ts` 8, `store-operations.ts` 7, `order.service.ts` 5, `catalog.service.ts` 5, `catalog-write-lock.ts` 4, `quotation-issue.repository.ts` 3, `quotation.repository.ts` 2, `public-store.ts` 1 |
| Gastos | 3 | 163 | `expense.repository.ts` 77, `scheduled-expense.repository.ts` 72, `expense-overview.repository.ts` 14 |
| Cuenta y privacidad | 9 | 120 | `privacy-cleanup.ts` 50, `account-closure.service.ts` 27, `account-closure-worker.ts` 12, `account-action.repository.ts` 9, `account-lock.ts` 8, `user.repository.ts` 4, `account-action.ts` 4, `auth.service.ts` 3, `account-action.service.ts` 3 |
| Inicio y plataforma | 2 | 46 | `dashboard-summary.repository.ts` 36, `admin-metrics.repository.ts` 10 |

### 5.1 Lo que sí cambia

| Cambio | Dónde | Cuánto |
|---|---|---|
| Leer la fila de `users` como si fuera el negocio (¿está abierto?) | `account-lock`, `customer.repository`, `payables.repository`, `account-closure.service`, `customer-privacy.service`, `receivables.service` (dos veces) | 7 consultas en 6 archivos |
| Escribir al dueño como autor | Ventas, garantías, inventario, compatibilidades, servicio, compras y privacidad | 95 en 18 archivos |
| Mostrar costos o utilidad | Respuestas de Inventario, Ventas, Compras, Servicio, Inicio y Excel | 45 archivos |
| Contar cuentas | `admin-metrics.repository`: cuenta usuarios; debe contar negocios y personas por separado | 1 archivo |

El ensayo lo confirmó: con esos cambios en una copia de la API, una empleada trabajó en un segundo negocio con id propio (ventas, fiado, compras, órdenes, gastos) y todo quedó a su nombre ([contrato, 14](business-contract.md#14-ensayo-local)).

## 6. Sesión y autenticación

- JWT de 7 días en la cookie HttpOnly `catalogo_session`, con `userId`, `email` y `sessionVersion`. El proxy del panel lo pasa como `Authorization`.
- `auth.middleware.ts` **lee el usuario en cada petición** y rechaza la cuenta cerrada o con otra `sessionVersion`. Por eso, desactivar a alguien puede valer desde la petición siguiente, sin esperar a que caduque el token.
- `admin.middleware.ts` mira `users.role`, que es de **plataforma**. No debe mezclarse con los roles del negocio.
- El proxy **no reenvía cabeceras** del navegador: habrá que dejar pasar la del negocio activo.
- El proxy **borra la cookie ante cualquier 401.** Varias rutas responden 401 cuando la cuenta está cerrada (`ACCOUNT_CLOSED`). Si un empleado recibiera un 401 porque *ese negocio* se cerró, perdería la sesión de todos los demás. Los errores del negocio deben ser 403 o 409.
- **Riesgo que ya existe:** el límite general es de 300 peticiones cada 15 minutos **por IP**, y el proxy no pasa la IP del cliente: todos los paneles comparten las IP de Vercel. Con varios empleados por negocio se agota antes. Hay que contar por persona.

## 7. Bloqueos e idempotencia

- `lockAccountForMoney` serializa por dueño (`account-money-v1`) y luego toma `users FOR SHARE`. Hay 63 usos de los bloqueos de cuenta. Con el mismo id, la clave no cambia: la API anterior y la nueva se siguen esperando entre sí durante el despliegue.
- Otros bloqueos de asesoría por dueño: `inventory-identity-v1`, `compatibility-v1`, `customer-phone-v1`, `order-customer-v1` y `sale-create-v1`. Hay uno global, el del correo.
- **Consecuencia:** dos cajeros del mismo negocio que cobran a la vez se esperan. Cada venta tarda milisegundos, así que se acepta. Es lo que impide vender dos veces la última unidad.
- Recibos: `SaleOperation`, `sale_money_operations`, `expense_operations`, `purchase_operations`, `compatibility_operations`, `store_operations`, `order_customer_operations`, `inventory_batch_chunk_receipts` e `inventory_workbook_saves`. Su clave es (dueño, operación). **No guardan quién la envió.** El permiso se comprueba antes de buscar el recibo.

## 8. Cierre de cuenta y anonimización

- `POST /auth/close` cierra **persona y negocio juntos**. Marca `users.closedAt`, y un trabajo borra recibos, anonimiza textos, borra fotos (`<id>/inventory`, `<id>/service`, `<id>/business` y por catálogo) y por último anonimiza al usuario.
- `ACCOUNT_PRIVACY_STEPS` recibe el dueño como `$1`. Sirve igual para un negocio.
- Cinco funciones de la base dejan limpiar o escribir según `users.closedAt`: `privacy_scope_allows`, `customer_privacy_guard`, `store_operation_guard`, `service_settings_guard` y `guard_closed_catalog_write`. Tienen que mirar el negocio.
- **Falta un camino que hoy no existe:** que una persona se vaya y el negocio siga, o al revés.

## 9. Copia de seguridad (B-1) y huella

`FINGERPRINT_SQL`, en `scripts/respaldo/comun.mjs`, suma **toda la base**: totales de dinero, existencias y filas por tabla. No separa por dueño. Las tablas nuevas entran solas en el conteo de filas, así que la huella cambiará en esas líneas al aplicar el paso 1. Los totales de ventas, existencias y saldos **no deben cambiar en ningún paso**: es la comprobación principal del despliegue.

## 10. Panel

- `lib/panel-navigation.ts` concentra el menú, con un `enabled` por entrada: es el lugar natural para módulos y permisos.
- El borrador de Vender (`useSellDraft.ts`) vive en `localStorage` **sin separar por cuenta**. Al cambiar de negocio aparecería la venta a medias del otro. Lo mismo con los planes que guarda la pantalla de compatibilidades por modelo y con el periodo de Inicio.
- La respuesta de Inicio ya trae `modules`, hoy fijo.
- `/api/product-lookup` valida la sesión pidiendo `/catalogs`; con la Tienda apagada, esa lectura no puede fallar.

## 11. Scripts y pruebas

- 69 suites de PostgreSQL siembran usuarios como dueños. Con el borrador aplicado siguen sirviendo, porque un trigger crea el negocio de cada usuario nuevo.
- `test:platform-metrics-postgres` borra sus usuarios al terminar: con miembros que no se pueden borrar, hay que ajustar su limpieza. `c-2` y `c-7b` comparan filas enteras y hay que excluir la columna `actorId`.
- `privacy-fixture.ts` debe sembrar un miembro, una invitación y una fila de actividad.
- Los de `/admin` (huérfanos de fotos, métricas) y la migración de fotos usan el id como carpeta: siguen valiendo.

## 12. Riesgos, de mayor a menor

| # | Riesgo | Cómo se evita |
|---|---|---|
| 1 | Invitar a alguien antes de que cada endpoint tenga su permiso: vería y haría todo. | Invitar es **lo último** de A-2. Una prueba recorre los 285 endpoints y falla si uno no declara permiso. |
| 2 | Costos o utilidad que se escapan en una respuesta, un Excel o un error. | Se quitan en el servidor, con una prueba que busca valores secretos en todas las respuestas, como ya se hace con la tienda. |
| 3 | Aplicar un paso con ventas en curso: en el ensayo hubo interbloqueos y una venta respondió 500. | Tomar todos los bloqueos a la vez y sin esperar, con reintento. En el ensayo, 42 de 42 pasos sin un solo error. |
| 4 | Volver a la API anterior cuando ya hay empleados o un segundo negocio: esos datos quedan sin acceso hasta volver. | Un interruptor. El punto sin retorno se cruza a propósito, no por accidente. |
| 5 | Un trabajo hecho con el negocio equivocado por tener dos pestañas. | La pestaña dice en qué negocio cree estar, y el servidor rechaza si no coincide. |
| 6 | Un empleado que cierra su cuenta y arrastra el negocio, o un dueño que se va y lo deja huérfano. | Reglas del último dueño, también en la base. |
| 7 | El límite de peticiones por IP. | Contar por persona antes de invitar. |
