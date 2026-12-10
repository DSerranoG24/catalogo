# Estado del proyecto Catalogo

Fecha de corte: **24 de noviembre de 2026**, rama `f1-expenses` sobre `main` (`b177f12`). Este documento describe lo que existe en el código del repositorio y lo que se ejecutó localmente en esa fecha. No acredita el estado de producción. Para desplegar, consulta [despliegue](despliegue.md); para probar, [pruebas](testing.md). La versión anterior está en [historial/2026-10-25-estado.md](historial/2026-10-25-estado.md).

## Módulos implementados

Rutas de la API bajo `/api`. Las tablas usan el nombre SQL real: los modelos de Prisma sin `@@map` conservan su nombre con mayúsculas (`"Sale"`, `"InventoryPublication"`, etc.).

| Módulo | Tablas principales | API | Interfaz |
|---|---|---|---|
| Cuentas y sesión: registro, Google, verificación de correo, recuperación, rol | `users`, `account_action_tokens`, `email_delivery_budgets` | `/auth`, `/me` | `/login`, `/verificar-correo`, `/recuperar-contrasena`, `/restablecer-contrasena` |
| Cierre de cuenta | `account_closure_jobs` | `POST /auth/close` | `/dashboard/cuenta`, `/cuenta-cerrada` |
| Administración y métricas de plataforma | `users.role` (agregados, sin tabla propia) | `/admin` | `/admin` |
| Tienda: diseño, qué se muestra, destacados, categorías y banners | `catalogs`, `store_category_settings`, `catalog_banners` e inventario | `/store`, `/catalogs` | `/dashboard/catalogo` |
| «Mi negocio»: nombre, logo, contacto, NIT, condiciones y país | `business_profiles` | `/business-profile` | `/dashboard/cuenta/negocio` |
| Productos de catálogo: fotos, edición masiva, importación Excel, reseñas | `products`, `product_images`, `product_reviews` (vacías; se borran en C-8b) | Retiradas en C-8: responden 404 | Sin pantalla desde C-6 |
| Catálogo público y carrito | Lectura de `catalogs` y del inventario (desde C-4; solo esa desde C-8) | `/public/catalogs` | `/c/[publicId]` |
| Pedidos, idempotencia y privacidad | `orders`, `order_items`, `order_deletion_markers` | `/orders` (incluye `anonymize`) | `/dashboard/ventas/pedidos` |
| Cotizaciones PDF | Columnas `quotation*` de `orders` y `catalogs` | Dentro de `/orders` | Panel de pedidos |
| Inventario: artículos y movimientos | `inventory_items`, `inventory_movements` | `/inventory/items`, `/inventory/items/:id/movements` | `/dashboard/inventario` |
| Ficha comercial (precio y costo de referencia) | `item_commercial_terms` | `/inventory/items/:id/commercial-terms` | Detalle de inventario |
| Imágenes de inventario | `"InventoryItemImage"` | `/inventory/items/:id/images` | Detalle de inventario |
| Hoja de inventario | `inventory_workbooks`, `inventory_workbook_saves` | `/inventory/workbook` | `/dashboard/inventario/hoja` |
| Lotes de inventario (CSV/XLSX con vista previa) | `inventory_batches`, `inventory_batch_rows`, `inventory_batch_chunk_receipts` | `/inventory/batches` | `/dashboard/inventario/lotes` |
| Publicación de inventario en catálogos | `"InventoryPublication"`, `products.inventoryItemId` (se borran en C-8b) | Retirada en C-8: `/inventory/publications` responde 404 | Oculta desde C-1: publicar nunca funcionó ([diagnóstico, 4.2](catalog-diagnosis.md#4-fallos-actuales-encontrados)) |
| Ventas presenciales: borrador, confirmación, entrega, cancelación, devoluciones parciales | `"Sale"`, `"SaleLine"`, `"SaleOperation"`, `"SaleReturn"`, `"SaleReturnLine"` y referencias en `inventory_movements` | `/sales` | `/dashboard/ventas` (Nueva venta con cobro, F2a-3a) y `/dashboard/ventas/historial` (Historial y detalle con cobros, F2a-3b) |
| Clientes e historial de ventas por cliente | `customers`, `"Sale".customerId` y columnas `customer*Snapshot` | `/customers` (incluye `archive`, `reactivate`, `/:id/sales`) | Dentro de `/dashboard/ventas` |
| Conversión de pedido a venta y revisión del cliente del pedido | `"Sale".sourceOrderId`, `orders.customerId`, `order_customer_operations` | `/orders/:id/convert-to-sale`, `customer-preview`, `customer-confirm`, `customer-matches` | Panel de pedidos |
| Gastos operativos F1a: categorías y gastos puntuales (en `main`; migración aplicada según el responsable) | `expense_categories`, `expenses`, `expense_operations`, `expense_events` y `recurring_expense_templates` | `/expense-categories` (incluye `seed`, `archive`, `reactivate`), `/expenses` (incluye `summary`, `overview`, `:id/void`) | `/dashboard/gastos` (menú «Dinero») y tarjeta en Inicio |
| Gastos F1b: gastos fijos y pagos programados (en `main` desde `1450a71`; migración aplicada según el responsable). Cierre del 26/11/2026 sin confirmar: meses futuros con proyección, fijos terminados y cabecera | `scheduled_expense_payments`, `expenses."scheduledPaymentId"` y uso de `recurring_expense_templates` | `/expenses/scheduled` (incluye `sync`, `:id/pay`, `:id/cancel`), `/expenses/recurring` (incluye `pause`, `resume`, `end`) | Tarjetas, chip «Fijos» y tarjeta «Gastos fijos» en `/dashboard/gastos`; filas de pagos en «Requiere tu atención» de Inicio |
| Pagos de la venta: esquema F2a-1 (en `main`, migración **no aplicada** en producción) y API F2a-2b (sin commit), sin interfaz | `sale_payment_entries`, `customer_credit_entries`, `sale_money_operations`, `receivable_settings` y `"Sale"."paymentMode"`, `paymentTermDays`, `paymentDueDate` | `/sales/:id/payments` (y `/:entryId/void`), `/sales/:id/customer`, `/sales/:id/refunds`, `/customers/:id/credit` (y `refunds`), `/auth/close/preview`; pagos en `confirm`, `deliver`, `cancel`, `returns` y `convert-to-sale` | Vender: cobro (F2a-3a), Historial y detalle (F2a-3b); aviso en el cierre de cuenta (F2a-3b) |
| Cartera por cobrar F2-2: API (en `main`, `058933b`; sin migración), F2-3: «Te deben» en Inicio y deudas iniciales en el cierre (en `main`, `b2286ae`) F2-4a: fiado en Vender y en el detalle (en `main`, `851294d`) y F2-4b: página Cartera (rama `f2-4b`, sin publicar) | `customer_receipts`, `customer_opening_debts`, `receivable_due_date_changes`, `customers."creditLimit"` (esquema F2-1) y los libros de F2a | `/receivables` (lista, `summary`, `settings`), `/customers/:id/receivables`, `/customers/:id/receipts` (y `void`), `/customers/:id/credit/apply`, `/customers/:id/opening-debts` (y `void`, `due-date`), `/sales/:id/due-date`, `/sales/:id/payment-terms`; fiado con `creditAmount` en `confirm` y `deliver` | Tarjeta «Te deben» y fila «n cuentas vencidas» en Inicio; deudas iniciales en el aviso de cierre (F2-3). Fiado en Vender, en el detalle y en Historial (F2-4a). `/dashboard/cartera` con la cuenta del cliente, abonos, deudas iniciales, cupo y plazo (F2-4b) |
| Compatibilidades privadas por artículo (incremento 1) | `device_brands`, `device_brand_names`, `device_models`, `device_model_names`, `compatibility_sets`, `item_compatibilities`, `compatibility_operations`, `compatibility_events` | `/device-brands`, `/device-models`, `/inventory/items/:id/compatibilities`, `compatibility-events` | Bloque «Compatibilidades» en `/dashboard/inventario` |

Contratos por módulo: [inventario](inventory.md), [hoja](inventory-sheet-contract.md), [ventas](sales-contract.md), [historial de clientes](customer-sales-history.md), [compatibilidades](inventory-compatibilities-design.md), [gastos](expenses-contract.md), [pagos de la venta y cartera (F2a/F2, aprobado)](sales-payments-cartera-contract.md), [cotizaciones](quotations.md), [importación](product-import.md) y [cuentas](accounts.md).

Reglas vigentes sin cambio: los pedidos del catálogo no reservan ni descuentan stock; solo confirmar una venta descuenta existencias. Los precios se calculan en el servidor. Las ventas y los pedidos conservan instantáneas.

De **pagos/cartera** existen el esquema de F2a-1 y la API de pagos de F2a-2b, sin pantallas ni fiado; el contrato de F2a/F2 está aprobado desde el 26/11/2026 ([sales-payments-cartera-contract.md](sales-payments-cartera-contract.md)). No existe **servicio técnico**. De **gastos** existen F1a y F1b (gastos fijos y pagos programados) en `main`. No hay soportes (fotos, F1c), proveedores como entidad, exportación, informes ni avisos por WhatsApp (F3).

## Migraciones

- Hay **40 migraciones** versionadas en `catalog-api/prisma/migrations` en la rama `f1-expenses` (desde `20261001144330_init` hasta `20261125000000_operating_expenses`); `main` tiene 39. No es un conteo del ledger remoto.
- Hay al menos 36 CHECK con nombre en SQL, además de triggers en `privacy_lifecycle`, `inventory_batches`, `private_item_compatibilities` y `sale_partial_returns_and_movement_roles`.
- **Aplicadas en producción según el responsable (24/11/2026)**, con `main` publicado en `648b1dc`:
  - `20261124100000_sale_integrity_checks`: 11 CHECK de Ventas.
  - `20261124200000_inventory_movements_allow_sale_origin`: admite `origin = 'SALE'`.

  No se verificó desde esta sesión.
- **Aplicada en producción según el responsable**, con `main` publicado en `b177f12`: `20261124210000_sale_partial_returns_and_movement_roles`. No se verificó desde esta sesión.
  Contiene el CHECK de rol frente a tipo, el índice y los triggers de devoluciones acumuladas y de transiciones. Se aplicó con el [anexo F0d del runbook](despliegue-2026-11-ventas.md#anexo-f0d-reglas-e-interfaz-de-ventas-20261124210000).
- **Aplicada en producción según el responsable (25/11/2026):** `20261125000000_operating_expenses` (Gastos F1a). No se verificó desde esta sesión.
- **Creada y ensayada en local, NO aplicada (26/11/2026):** `20261126100000_sale_payments_ledger` (Pagos de la venta F2a-1). Solo añade: 4 enums, 3 columnas en `"Sale"` (`paymentMode` con valor por defecto `LEGACY`, así que todas las ventas existentes quedan `LEGACY` sin reescribir filas), 4 tablas, 7 CHECK, 19 índices, 8 funciones y 14 triggers. Con ella hay 42 migraciones. Procedimiento: [runbook de F2a-1](despliegue-f2a-1.md), empezando por [la consulta de solo lectura](sql/verify-sale-payments-preflight.sql). La API publicada hoy es compatible con el esquema nuevo; la API nueva necesita la migración antes.
- **Aplicada en producción según el responsable (26/11/2026):** `20261126000000_scheduled_expense_payments` (1 tabla, 1 enum, 1 columna en `expenses`, 3 CHECK, 2 índices únicos parciales, 2 funciones y 4 triggers; solo añade). No se verificó desde esta sesión. Hay 41 migraciones en `main`. Procedimiento: [runbook de F1b](despliegue-f1b.md), empezando por [la consulta de solo lectura](sql/verify-scheduled-preflight.sql).
- `20261124000000_private_item_compatibilities` está confirmada en Git. **En este corte no se ha verificado si ya se aplicó en algún entorno.**
- Tres migraciones tienen nombres poco descriptivos generados con `prisma migrate dev`: `20261120194535_ultima` (crea ventas), `20261120204832_new` (imágenes y publicaciones de inventario) y `20261121004537_n` (`"Sale".sourceOrderId`). No deben renombrarse si ya están aplicadas.

## Comprobaciones del 24 de noviembre de 2026

Se ejecutaron en Windows con Node `v24.19.0` entre las 15:15 y las 15:17 (UTC−5), con dobles y sin acceso a producción ni a PostgreSQL real.

| Paquete | Comando | Resultado |
|---|---|---|
| API | `npm.cmd test` | Correcto: 344 pruebas, 344 aprobadas y 0 fallidas |
| API | `npm.cmd run build` (`tsc`, incluye typecheck) | Correcto |
| API | `npm.cmd run lint` | No existe el script |
| Frontend | `npm.cmd test` | Correcto: 35 grupos `PASS` |
| Frontend | `npm.cmd run lint` | Correcto: 0 errores; 4 advertencias `no-img-element` que ya existían en componentes públicos |
| Frontend | `npm.cmd run build` | Correcto, compilado con **Turbopack** (Next.js 16.3.8) |

Repetición tras el bloque de integridad de Ventas (24/11/2026, 15:58–15:59 UTC−5):
- API: `npm.cmd test` correcto, 352/352. `npm.cmd run build` y `prisma validate` correctos.
- Frontend: `npm.cmd test` correcto, 35 grupos. `npm.cmd run lint` sin errores, con las mismas 4 advertencias. `npm.cmd run build` correcto con Turbopack.
- Ensayo PostgreSQL `npm.cmd run test:sales-postgres`: 11/11 etapas sobre las 37 migraciones, en un clúster temporal local en el puerto 55491. El clúster se eliminó al terminar. El origen `SALE` se amplió solo en el esquema desechable para poder ejecutar las etapas de ventas.

Repetición tras la corrección del origen `SALE` (F0c, 24/11/2026, 16:18–16:23 UTC−5):
- API: `npm.cmd test` correcto, 352/352. `npm.cmd run build` y `prisma validate` correctos.
- Frontend: `npm.cmd test` correcto, 35 grupos. `npm.cmd run lint` sin errores, con las mismas 4 advertencias. `npm.cmd run build` correcto con Turbopack.
- Ensayo PostgreSQL `npm.cmd run test:sales-postgres`: **19/19 etapas sobre las 38 migraciones reales, sin cambios manuales en el esquema**. Clúster temporal local en el puerto 55492, eliminado al terminar.
- `docs/sql/verify-sale-integrity.sql` completo se ejecutó con `psql` sobre ese esquema: todas sus sentencias son válidas y termina en `ROLLBACK`.

Repetición tras las reglas de Ventas (F0d, 24/11/2026, 17:59–18:03 UTC−5):
- API: `npm.cmd test` correcto, 360/360. `npm.cmd run build` y `prisma validate` correctos.
- Frontend: `npm.cmd test` correcto, 35 grupos. `npm.cmd run lint` sin errores, con las mismas 4 advertencias. `npm.cmd run build` correcto con Turbopack.
- Ensayo PostgreSQL `npm.cmd run test:sales-postgres`: **24/24 etapas sobre las 39 migraciones reales, sin cambios manuales**. Clúster temporal local en el puerto 55493, eliminado al terminar. El archivo SQL de verificación completo es válido con `psql`.

Gastos F1a (rama `f1-expenses`, 24/11/2026, hasta las 20:40 UTC−5):
- API: `npm.cmd test` correcto, 370/370. `npm.cmd run build` y `prisma validate` correctos. No existe script `lint`.
- Ensayo PostgreSQL `npm.cmd run test:expenses-postgres`: **14/14 etapas sobre las 40 migraciones reales** (matriz de dos cuentas, idempotencia, triggers, concurrencia y `EXPLAIN` con 20 000 filas). Clúster temporal local, eliminado al terminar. `docs/sql/verify-expenses-preflight.sql` es válido con `psql`.
- Frontend: `npm.cmd test` correcto (incluye `verify-expenses-ui`). `npm.cmd run lint` sin errores, con las mismas 4 advertencias. `npm.cmd run build` correcto.
- Navegador: `test:expenses-browser` (17 comprobaciones), `test:sales-browser` (igual antes y después de extraer el hook común) y `test:inventory-browser` (11/11), correctos.

No existe un script `typecheck` independiente en ninguno de los dos paquetes; los builds hacen la comprobación de tipos. En este corte no se ejecutaron los scripts de navegador, E2E ni PostgreSQL. El 24 de noviembre, durante el cierre de compatibilidades, pasaron los navegadores de compatibilidades, inventario, ventas por cliente y clientes de pedidos. El de inventario solo pasa si se ejecuta desde una ruta con `C:\` en mayúscula; con `c:\` en minúscula, webpack duplica módulos de Next.

Gastos F1b (rama `f1b-scheduled`, 26/11/2026):
- API: `npm.cmd test` correcto (385/385) y `npm.cmd run build` correcto. No existe script `lint`.
- PostgreSQL en clúster local desechable: `test:scheduled-postgres` (esquema, API y cifras sobre 41 migraciones, sin deriva), `test:expenses-postgres` (15 etapas) y `test:dashboard-postgres`, correctos.
- Frontend: `npm.cmd test`, `npm.cmd run lint` (0 errores, las 4 advertencias de siempre), `tsc --noEmit` y `npm.cmd run build`, correctos.
- Navegador: `test:expenses-browser` (F1a y F1b), `test:dashboard-browser` y `test:panel-browser`, correctos.

Cierre de F1b (26/11/2026, sin commit): API 386/386 y build correctos (sin script `lint`); `test:scheduled-postgres` con las etapas `FUTURE_*` correcto; frontend `test`, `lint` y `build` correctos; `test:expenses-browser` con meses futuros, «Terminados» y la cabecera a 320–1440 px (incluidos 1132 y 1280), correcto.

Pagos de la venta F2a-1 (26/11/2026, en `main` desde `b2cbacf`), en Windows con un clúster PostgreSQL 17 local desechable (puerto 55494, eliminado al terminar):
- API: `npm.cmd run build` correcto y `npm.cmd test` 386/386. No existe script `lint`. `prisma validate` correcto.
- PostgreSQL: `test:sale-payments-postgres` (nuevo) con 21 comprobaciones correctas. Cubre las ventas existentes que quedan `LEGACY`, la deriva nula, los CHECK, las FKs entre cuentas, la solo inserción, la idempotencia, las invariantes con el ejemplo de $300.000 y la compatibilidad del servicio de Ventas actual. Con 42 migraciones también pasaron `test:sales-postgres` (24 etapas), `test:expenses-postgres` (15), `test:scheduled-postgres` y `test:dashboard-postgres`. Con 200 000 ventas, la migración tarda menos de 1 s (la sentencia más lenta, 105 ms).
- `test:sales-postgres` fallaba desde F1a porque exigía que las migraciones de Ventas fueran las últimas; `test:scheduled-postgres` exigía que F1b fuera la última. Se corrigieron para buscar sus migraciones por nombre.
- Frontend (sin cambios): `npm.cmd run lint` sin errores (las 4 advertencias de siempre), `npm.cmd test` (37 grupos `PASS`) y `npm.cmd run build`, correctos.

Bloqueo único por cuenta F2a-2a (26/11/2026, sin commit), con un clúster PostgreSQL 17 local desechable (puerto 55495, eliminado al terminar):
- Cambio: `lockAccountForMoney` (`catalog-api/src/repositories/account-lock.ts`) en confirmar, entregar, cancelar y devolver ventas, la conversión de pedidos, todas las mutaciones y el `sync` de Gastos (sustituye a `expenses-v1`), el movimiento manual y la aplicación de lotes de inventario. El cierre de cuenta toma el mismo bloqueo primero. Sin cambios de esquema, de respuestas ni de códigos de error. Regla para código nuevo en [Agents.md](../Agents.md).
- API: `npm.cmd run build` correcto y `npm.cmd test` 387/387 (una prueba nueva del orden de bloqueo). No existe script `lint`.
- PostgreSQL: `test:account-lock-postgres` (nuevo), ocho vueltas por par y dos ejecuciones completas, sin `40P01`. Con el orden anterior (servicios de Ventas y cierre sin el cambio), el mismo ensayo se traba en la primera vuelta. También pasaron `test:sales-postgres` (24), `test:expenses-postgres` (15), `test:scheduled-postgres`, `test:dashboard-postgres`, `test:sale-payments-postgres` y `test:inventory-batches-postgres` (10).
- `test:inventory-postgres` falla en `BASELINE_MIGRATIONS` también sin este cambio: crea usuarios y productos con el cliente de Prisma actual sobre una cadena de migraciones parcial. Pendiente de corregir aparte, como se hizo con el de Ventas.
- Frontend (sin cambios): lint sin errores (las 4 advertencias de siempre), `npm.cmd test` (37 grupos) y build, correctos.

API de pagos F2a-2b (26/11/2026, sin commit), con un clúster PostgreSQL 17 local desechable (puerto 55496, eliminado al terminar):
- API: `npm.cmd run build` correcto y `npm.cmd test` 394/394, con 7 pruebas nuevas en `sale-payment.test.ts`: cálculos con el ejemplo de $300.000, devolución de $150.000 y total, validación y hash. No existe script `lint`.
- PostgreSQL: `test:sale-payments-api-postgres` (nuevo), 15 etapas en dos ejecuciones:
  - pago mixto, anticipo y entrega, entrega con saldo rechazada sin escribir nada;
  - cancelación con anticipo, con y sin cliente («Devolver ahora» incluido);
  - devoluciones parciales y totales;
  - usar y devolver saldo a favor, anular pagos;
  - idempotencia, dos anticipos simultáneos, ventas `LEGACY` sin cambios;
  - vincular cliente, conversión con pagos, otra cuenta;
  - vista previa y cierre.
- Con el código nuevo también pasaron `test:sales-postgres` (24), `test:expenses-postgres` (15), `test:scheduled-postgres`, `test:dashboard-postgres`, `test:sale-payments-postgres`, `test:inventory-batches-postgres` (10) y `test:account-lock-postgres` (0 deadlocks; el par de cierre ahora envía `confirmOpenBalances`).
- `openapi.json`: solo las 16 rutas y 12 esquemas nuevos o cambiados; el resto del documento no se regeneró.

Vender › Nueva venta F2a-3a (27/11/2026, sin commit; [diseño](diseno/README.md#vender--nueva-venta-dashboardventas-f2a-3a)):
- **Pantalla:** `/dashboard/ventas` es la nueva pantalla de venta con cobro (maqueta `docs/diseno/vender-escritorio.png`). La vista anterior pasa a `/dashboard/ventas/historial` sin cambios. «Ver ventas» de Inicio y «Abrir Ventas» de un pedido convertido llevan a Historial.
- **Cobro:** «Cobrar y entregar» guarda el borrador y hace una sola llamada `confirm` con `deliverImmediately` y los pagos.
- **API:** sin cambios.
- **Frontend:**
  - `npm.cmd run lint`: sin errores (las 4 advertencias de siempre);
  - `tsc --noEmit` correcto;
  - `npm.cmd test`: los 37 grupos de siempre más `verify-pos-ui` (9 bloques de la lógica de cobro);
  - `npm.cmd run build` correcto.
- **Navegador:** `test:sell-browser` (nuevo, 11 bloques) correcto. Con las rutas actualizadas a Historial también pasaron `test:sales-browser`, `test:customer-sales-browser`, `test:panel-browser` y `test:dashboard-browser`.
- **API sin cambios:** `npm.cmd run build` correcto y `npm.cmd test` 394/394; no existe script `lint`.

Vender › Historial y detalle F2a-3b (27/11/2026, en `main` desde `19cf72c`; [diseño](diseno/README.md#vender--historial-y-detalle-de-la-venta-dashboardventashistorial-f2a-3b)):
- **Commits:** `c59d4f7` (A: formulario de cliente a una columna en el ticket y refresco de tarjetas y «Ventas hoy» tras cobrar), `aa7157d` (B–D: Historial nuevo, detalle como panel lateral con cobros y aviso de cierre de cuenta), un ajuste de la hoja móvil y el de documentación con la maqueta `diseno/cartera.png`.
- **Pantalla:** Historial con pagado, saldo y estado; filtros de estado y de cliente; detalle con libro de pagos y las acciones de la API de F2a-2b (cobrar el resto y entregar, anticipo, entregar, cancelar, devoluciones, devolver dinero, devolver saldo a favor, anular), con motivo obligatorio y reintento idempotente; enlace directo `?venta=<id>` desde Inicio y desde un pedido convertido. La pantalla anterior de Ventas y sus componentes se retiraron; los borradores se continúan en Nueva venta (`?borrador=<id>`).
- **Cierre de cuenta:** lee la vista previa, muestra lo abierto y envía `confirmOpenBalances` cuando el dueño lo confirma.
- **API:** sin cambios. **E (pagos obligatorios al confirmar) no se hizo**: la conversión de pedidos (`POST /orders/:id/convert-to-sale`, panel de Pedidos) confirma sin pagos y, en «Confirmar y entregar», necesitaría cobrar el total sin tener pantalla de cobro. Se mantiene la interpretación 1 de la [sección 17 del contrato](sales-payments-cartera-contract.md#interpretaciones-del-implementador).
- **Frontend:** `npm.cmd run lint` sin errores (las 4 advertencias de siempre); `tsc --noEmit` correcto; `npm.cmd test` correcto (incluye `verify-pos-ui` y la nueva `verify-sale-detail-ui`); `npm.cmd run build` correcto.
- **Navegador:** `test:sale-detail-browser` (nueva, 16 bloques), `test:sell-browser` (12), `test:sales-browser` y `test:customer-sales-browser` (adaptadas a la pantalla nueva), `test:dashboard-browser`, `test:panel-browser`, `test:order-customers-browser` y `verify-order-privacy-browser`, correctas.
- **API:** `npm.cmd run build` correcto y `npm.cmd test` 394/394; no existe script `lint`.

Cierre de F2a-3 con F2a-3c (27/11/2026, en `main` desde `7adbbf5`; [reglas en el contrato, sección 18](sales-payments-cartera-contract.md#18-reglas-de-f2a-3c-decisiones-del-27112026)):
- **Commits:** `887c859` (A: anular y reemplazar, API), `f218a1d` (B: pagos obligatorios al confirmar y conversión sin entrega, API), `f5d8c0b` (C: interfaz) y el de documentación.
- **API:** `POST /sales/:id/payments/:entryId/replace`; anulación simple de pagos de ventas entregadas rechazada (`VOID_REQUIRES_REPLACEMENT`); reparación de saldos anteriores con `POST /sales/:id/payments`; `confirm` sin pagos → `PAYMENTS_REQUIRED`; conversión en `CONFIRMED` siempre `TRACKED` y `DELIVERED` → `ORDER_CONVERSION_DELIVERY_REMOVED`. Sin cambios de esquema. `openapi.json` actualizado en esas rutas.
- **Interfaz:** «Anular y reemplazar» en ventas entregadas, «Registrar pago» solo para reparar saldos anteriores, la conversión de pedidos abre el detalle de la venta nueva, «No encontramos esa venta» para `?venta=` incompleto o inexistente.
- **API, comprobaciones:** `npm.cmd run build` correcto y `npm.cmd test` 397/397; no existe script `lint`. En dos ejecuciones previas falló una vez por tiempo «owned movement locks row…» (inventario, límite de 5 s, ajeno a este cambio); en las siguientes pasó.
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable en el puerto 55497, eliminado al terminar; 42 migraciones): `test:sale-payments-api-postgres`, `test:sales-postgres` (24 etapas), `test:sale-payments-postgres`, `test:account-lock-postgres`, `test:dashboard-postgres`, `test:expenses-postgres` (15), `test:scheduled-postgres` y `test:inventory-batches-postgres` (10), correctos.
- **Frontend:** lint sin errores (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`, correctos. Navegador: `test:sale-detail-browser` (con los bloques de F2a-3c), `test:sell-browser`, `test:sales-browser`, `test:customer-sales-browser`, `test:dashboard-browser`, `test:panel-browser`, `test:order-customers-browser`, `verify-order-privacy-browser` y `test:expenses-browser`, correctos.

Cierre de F2a con F2a-4 (30/11/2026, publicado en `main` en `d1c8a3b`; [reglas en el contrato, 18.1](sales-payments-cartera-contract.md#181-f2a-4-reintento-de-la-conversión-y-reemplazo-por-el-mismo-método-30112026)):
- **Commits:** `cd01a27` (Agents.md), `83fd328` (A: API), `7ec001b` (B: interfaz) y `d1c8a3b` (documentación). Antes de publicar pasaron `verify-order-customer-browser`, `verify-order-privacy-browser` y `test:sale-detail-browser`, las tres pruebas de navegador que montan el panel de Pedidos.
- **Agents.md:** prohíbe leer `.env` y credenciales, consultar producción (también con Prisma) y hacer merge o push a `main` sin autorización del dueño en el mismo turno.
- **API:** `ORDER_ALREADY_CONVERTED` incluye `saleId` (opcional, solo la venta del dueño). Sin cambios de esquema. El controlador de la conversión se construye con su servicio (`createConvertOrderToSaleController`) para probarlo por HTTP. `openapi.json` actualizado a mano en esa ruta (el generador produce un archivo más antiguo que el confirmado).
- **Interfaz:** la conversión conserva su `operationId` hasta una respuesta definitiva; «Este pedido ya se convirtió en venta» abre la venta o, sin `saleId`, enlaza a Historial. «Anular y reemplazar» preselecciona un método distinto del anulado y bloquea el mismo método.
- **API, comprobaciones:** `npm.cmd run build` correcto y `npm.cmd test` 401/401; no existe script `lint`. PostgreSQL 17 local desechable (puerto 55498, eliminado al terminar; 42 migraciones): `test:sale-payments-api-postgres` (con la etapa F2a-4), `test:sales-postgres` (24 etapas), `test:sale-payments-postgres` y `test:account-lock-postgres`, correctos.
- **Frontend:** lint sin errores (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (incluye la nueva `verify-order-conversion-ui`) y `npm.cmd run build`, correctos. Navegador: `test:sale-detail-browser` con los bloques de F2a-4, correcto.

Aislamiento de las pruebas de la API, T-1 (30/11/2026, en `main` desde `fc4348e`; [pruebas](testing.md#aislamiento-ninguna-prueba-de-la-api-se-conecta-a-una-base-real)):
- `npm.cmd test` no ve ningún `.env`: quita las variables de la API del entorno y usa una `DATABASE_URL` local que no conecta (`127.0.0.1:1`), con secretos de prueba. Una guarda precargada aborta antes de importar Prisma si `DATABASE_URL` no apunta a `localhost`, `127.0.0.1` o `::1`.
- El doble de `inventory.test.ts` reenviaba al cliente real lo que no interceptaba (el bloqueo `account-money-v1` de `moveInventory`). Ahora lo intercepta y falla ante cualquier otra llamada. Una prueba impide que otro doble reenvíe al cliente real. Ninguna prueba dependía de datos reales.
- Los ensayos `test:*-postgres` exigen `ALLOW_LOCAL_DB_TESTS=1`, importan la guarda primero (también `test:receivables-schema-postgres` de F2-1) y no heredan secretos del shell.
- La prueba que comprueba esa primera importación fallaba en checkouts con CRLF (`core.autocrlf`); corregida y publicada con F2-1.
- Seguían fallando, igual que antes de T-1 (corregidas en I-1 y T-2): `test:inventory-postgres`, `verify-catalog-theme-postgres`, `verify-catalog-highlights-postgres`, `verify-platform-metrics-postgres`, `test:inventory-workbook-http-postgres` y `verify-order-idempotency-postgres` (detalle en [pruebas](testing.md)).

Cartera F2-1, esquema (30/11/2026; migración aplicada en producción por el dueño el 30/11/2026 y código publicado en `main`; [contrato, sección 19](sales-payments-cartera-contract.md#19-esquema-f2-1-implementado); [runbook](despliegue-f2-1.md)):
- **Migración** `20261130100000_receivables_portfolio`: deuda inicial, abonos, registro de cambios de vencimiento, cupo en clientes, `RECEIPT_ALLOCATION`, documento en el libro (venta o deuda inicial), cruce de saldo a favor con deudas, CHECK, FKs compuestas, índices de cartera e invariantes al confirmar. Solo añade.
- **API:** cliente de Prisma con los modelos nuevos; `creditLimit` omitido en las respuestas de clientes; ensayo nuevo `test:receivables-schema-postgres`; el ensayo de F2a-1 registra el cambio de vencimiento. Sin rutas nuevas; el fiado sigue apagado.
- **Comprobaciones** (repetidas el 30/11/2026 tras rebasar sobre T-1, con la guarda de pruebas): PostgreSQL 17 local desechable (puerto 55498, eliminado al terminar; 43 migraciones): `test:receivables-schema-postgres` (13 etapas, sin deriva), `test:sales-postgres` (24), `test:sale-payments-postgres`, `test:sale-payments-api-postgres` y `test:account-lock-postgres`, correctos. API: `tsc`, `npm.cmd run build` y `npm.cmd test` 407/407 (sin `.env` ni base, T-1). Frontend sin cambios: lint (las 4 advertencias de siempre), `npm.cmd test` y `npm.cmd run build`, correctos.

Cartera F2-2, API (01/12/2026, publicada en `main` en `058933b` con autorización del dueño; [contrato, sección 20](sales-payments-cartera-contract.md#20-api-de-cartera-f2-2-implementada)):
- **Decisiones del dueño del 01/12/2026:** el cupo superado responde `409 CREDIT_LIMIT_EXCEEDED` hasta que la petición trae `confirmCreditLimit: true`; el fiado se pide con `creditAmount`, igual al saldo que queda. Sin él, `SALE_BALANCE_DUE` como antes.
- **API:**
  - abonos por vencimiento o al documento elegido, y su anulación;
  - cruce manual del saldo a favor;
  - deudas iniciales (crear, anular y cambiar el vencimiento);
  - vencimiento de ventas entregadas y plazo de ventas confirmadas;
  - ajustes del plazo;
  - resumen, lista y extracto;
  - `creditLimit` como cadena en toda respuesta con un cliente;
  - fiado encendido (`CREDIT_SALES_ENABLED`); toda entrega `TRACKED` fija su vencimiento.

  Sin cambios de esquema. `openapi.json` editado a mano: regenerarlo borra contenido escrito a mano.
- **API, comprobaciones:** `tsc` y `npm.cmd run build` correctos; `npm.cmd test` 417/417, con 10 pruebas nuevas en `receivables.test.ts` (dobles estrictos, orden de bloqueo, repetición antes de leer, códigos y BigInt por HTTP). No existe script `lint`.
- **PostgreSQL real:** clúster PostgreSQL 17 local desechable en el puerto 55498, 43 migraciones, eliminado al terminar.
  - `test:receivables-api-postgres` (nuevo): 16 etapas con dos dueños y HTTP. Incluye EXPLAIN con 20 000 ventas más 100 000 de otra cuenta: lista 123 ms y resumen 112 ms, por el índice parcial de F2-1 y sin `Seq Scan` sobre `"Sale"`.
  - También pasaron `test:sales-postgres` (24), `test:sale-payments-postgres`, `test:sale-payments-api-postgres`, `test:account-lock-postgres`, `test:receivables-schema-postgres`, `test:dashboard-postgres`, `test:expenses-postgres`, `test:scheduled-postgres` e `test:inventory-batches-postgres`.
  - En tres ensayos se actualizaron las aserciones del fiado apagado: sin plazo, sin vencimiento y sin cupo en las respuestas.
- **Frontend sin cambios:** lint sin errores (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (37 grupos) y `npm.cmd run build`, correctos.

Cartera F2-3, Inicio y cierre de cuenta (01/12/2026, publicada en `main` en `b2286ae` con autorización del dueño; [contrato, sección 21](sales-payments-cartera-contract.md#21-cartera-en-inicio-y-en-el-cierre-de-cuenta-f2-3)):
- **API:** bloque opcional `receivables` en `GET /dashboard/summary` con la misma función y consulta que `GET /receivables/summary` (`readReceivablesSummary`), y `openingDebts` en la vista previa del cierre. Sin cambios de esquema. `openapi.json` editado a mano en las dos rutas y en el cierre.
- **API, comprobaciones:** `tsc`, `npm.cmd run build` y `npm.cmd test` 418/418, con una prueba nueva del bloque (doble estricto, día de Bogotá del reloj de la base, cadenas). No existe script `lint`.
- **PostgreSQL real:** clúster PostgreSQL 17 local desechable en el puerto 55499, 43 migraciones, eliminado al terminar.
  - `test:dashboard-receivables-postgres` (nuevo): cuenta vacía, dos dueños con Inicio igual a `GET /receivables/summary` antes y después de un abono, y cierre con una deuda inicial (abierta, pagada y anulada).
  - También pasaron `test:dashboard-postgres` (con la aserción de `modules` ampliada), `test:scheduled-postgres`, `test:sale-payments-api-postgres`, `test:receivables-api-postgres`, `test:sales-postgres`, `test:sale-payments-postgres`, `test:account-lock-postgres`, `test:receivables-schema-postgres` y `test:expenses-postgres`.
- **Frontend:**
  - tarjeta «Te deben», fila «n cuentas vencidas» (sin enlace) y fila de deudas iniciales en el aviso de cierre; todo oculto o en cero sin el bloque;
  - lint sin errores (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (37 grupos, con el bloque en `verify-dashboard-ui` y el cierre en `verify-sale-detail-ui`) y `npm.cmd run build`, correctos;
  - navegador: `test:dashboard-browser` (escenarios con y sin bloque, sin vencido, y cuatro tarjetas a 375, 768, 1024 y 1440 px) y `test:sale-detail-browser`, correctos.

Cartera F2-4a, fiado en Vender y en el detalle (01/12/2026, publicada en `main` en `851294d` con autorización del dueño; [contrato, sección 22](sales-payments-cartera-contract.md#22-fiado-en-vender-y-en-el-detalle-de-la-venta-f2-4a)):
- **Solo frontend.** Sin cambios de API, esquema ni migración.
  - «Fiado» en el ticket, cuando la API lo tiene, con cliente obligatorio, plazo editable y «Vence el dd/mm/aaaa»; aviso de cupo con «Fiar de todas formas».
  - En el detalle: cobrar el resto con fiado vinculando un cliente, «Cambiar vencimiento» con motivo y «Cambiar plazo».
  - En Historial: vencimiento y «Vencido».
- **Comprobaciones del frontend:**
  - lint sin errores (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (37 grupos, con el fiado en `verify-pos-ui`) y `npm.cmd run build`, correctos;
  - navegador: `test:fiado-browser` (nuevo, 12 etapas), `test:sell-browser` y `test:sale-detail-browser`, correctos.

Cartera F2-4b, página Cartera y cuenta del cliente (01/12/2026, publicada en `main` en `4ac6ff2` con autorización del dueño; [contrato, sección 23](sales-payments-cartera-contract.md#23-página-cartera-y-cuenta-del-cliente-f2-4b)):
- **Solo frontend.** Sin cambios de API, esquema ni migración.
  - `/dashboard/cartera` con cifras, filtros, búsqueda, lista paginada y la cuenta del cliente: abonos con «Abonar el total», anulación, cruce de saldo a favor, deudas iniciales, cupo, plazo del negocio y WhatsApp manual.
  - «Cartera» en el menú y en la barra móvil, que ahora tiene una columna por entrada.
  - Enlaces desde Inicio; «Abonar» en el detalle de una venta fiada en lugar de «Registrar pago».
- **Comprobaciones del frontend:**
  - lint sin errores (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (37 grupos, más el nuevo `verify-cartera-ui`) y `npm.cmd run build`, correctos;
  - navegador: `test:cartera-browser` (nuevo, 16 comprobaciones), `test:sell-browser`, `test:sale-detail-browser`, `test:dashboard-browser` y `test:fiado-browser`, correctos;
  - también `test:panel-browser`, con el menú, la barra móvil y el número de entradas actualizados.

Cartera F2-4c, correcciones de la prueba en producción (02/12/2026, rama `f2-4c` sobre `main` en `01ce1ec`, sin merge ni push; [contrato, sección 23](sales-payments-cartera-contract.md#23-página-cartera-y-cuenta-del-cliente-f2-4b)):
- **Solo frontend.** Sin cambios de API, esquema ni migración; usa `GET /customers` y `POST /customers`, que ya existían.
  - Clientes sin deuda: una búsqueda sin resultados en Cartera ofrece «Otros clientes» y «Crear cliente»; su cuenta abre en $ 0 para definir el cupo o registrar una deuda inicial. «Registrar abono» sigue solo para clientes con deuda.
  - La fila de la lista ya no monta el nombre sobre el monto con el panel abierto (fallaba a 1024–1279 px; la prueba nueva lo reproduce con la fila anterior).
  - Acción rápida «Registrar abono» en Inicio, solo con Cartera disponible.
  - Las cuatro cifras de Cartera ya no se parten: monto completo, un tamaño menor o la forma corta de Inicio («$ 1,9 M»), según el ancho de la tarjeta.
- **Comprobaciones del frontend:**
  - lint sin errores (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`, correctos;
  - navegador: `test:cartera-browser` (20 comprobaciones, con cliente sin deuda, alta desde Cartera, fila a 1024/1164/1280/1440 px con y sin panel y a 375 px, y la acción de Inicio), `test:dashboard-browser` (acción rápida con y sin módulo), `test:sell-browser`, `test:sale-detail-browser` y `test:fiado-browser`, correctos.

Inventario v2 I-1, esquema base (01/12/2026, rama `i-1` sobre `main` en `4ac6ff2`, sin merge ni push; migración **no aplicada**; [contrato, sección 9](inventory-v2-contract.md#9-fases-cada-una-desplegable-con-api-y-frontend-publicados-a-la-vez); [runbook](despliegue-i-1.md)):
- **Paso 0** (commit aparte, `9e712db`): `test:inventory-postgres` crea sus datos previos con SQL explícito y vuelve a pasar.
- **Migración** `20261201100000_inventory_v2_base` (44.ª): referencias `inventory_products` (una por artículo, mismo id y nombre, `QUANTITY`, activas), categorías del dueño `inventory_categories` (vacías), y en `inventory_items` `productId` (obligatorio tras el relleno), tres pares de atributos, condición (`NEW`), código de barras único por dueño, garantía en días (0) y clave de búsqueda. FKs compuestas por dueño, CHECK y triggers que crean la referencia de un artículo dado de alta sin ella y mantienen la clave al cambiar nombre, SKU, código de barras, atributos, nombre o marca de la referencia y compatibilidades (modelos, alias, conjuntos y estado). Solo reescribe filas en el relleno.
- **API:** cliente de Prisma con los modelos nuevos; ensayo nuevo `test:inventory-v2-schema-postgres`; `test:sales-postgres`, `test:sale-payments-postgres` y `test:expenses-postgres` crean con SQL los artículos de su esquema intermedio. Sin rutas nuevas ni cambios de comportamiento. Frontend sin cambios.
- **PostgreSQL real:** clúster PostgreSQL 17 local desechable (puerto 55500, eliminado al terminar; 44 migraciones).
  - `test:inventory-v2-schema-postgres`: 11 etapas; la migración tardó 2,3 s sobre 10 005 artículos (proceso de Prisma incluido), sin deriva.
  - También pasaron `test:inventory-postgres`, `test:inventory-batches-postgres`, `test:sales-postgres`, `test:sale-payments-postgres`, `test:sale-payments-api-postgres`, `test:account-lock-postgres`, `test:expenses-postgres`, `test:scheduled-postgres`, `test:receivables-schema-postgres`, `test:receivables-api-postgres`, `test:dashboard-postgres` y `test:dashboard-receivables-postgres`. `test:inventory-workbook-http-postgres` sigue fallando como antes (`app.listen is not a function`).
  - La consulta previa [`verify-inventory-v2-preflight.sql`](sql/verify-inventory-v2-preflight.sql) se comprobó antes (0, 0, F2-1) y después (30 objetos, 11 columnas, referencias = artículos).
- **Comprobaciones:** API `tsc`, `npm.cmd run build` y `npm.cmd test` 418/418 (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`, correctos.

Catálogo C-8b, despliegue 1: el código deja de usar las tablas antiguas (09/12/2026, en `main` (`3dbab4b`) por avance rápido de la rama `c-8b-1`, autorizado por el dueño; Render y Vercel en verde según el dueño; **sin migración**; [runbook](despliegue-c-8b.md)):
- **Tablas antiguas:** ningún código lee ni escribe `products`, `categories`, `product_images`, `product_reviews`, `"InventoryPublication"` ni `order_items.productId`. La conversión de pedido a venta lee la línea con un `select` explícito. El borrado de catálogo, el cierre de cuenta, la cola de archivos y los huérfanos ya no las miran. Los modelos siguen en `schema.prisma` hasta el despliegue 2; `legacy-catalog-models.test.ts` falla si se vuelven a usar.
- **Rutas retiradas** (404 genérico): `POST /catalogs`, `GET` y `DELETE /catalogs/:id`, el logo del catálogo (`POST` y `DELETE`), `archive`, `reactivate` y `order-count`. Ni el panel publicado ni el nuevo las llaman.
- **Inicio:** «Publica tu tienda» usa la regla de Catálogo (`store-eligibility`), en un commit propio.
- **Panel:** el diálogo de borrado muestra solo Pedidos y Banners. El panel anterior funciona con la API nueva y al revés.
- **Pruebas:** API `npm.cmd test` 417/417, 34 suites `test:*-postgres` (nueva: `test:c-8b-code-postgres`, con las tablas y sin ellas) y navegador del panel.

Catálogo C-8, retirar lo antiguo (09/12/2026, en `main` (`b2a2b27`) por avance rápido de la rama `c-8`, autorizado por el dueño el 09/12/2026, **sin migración**; `STORE_SOURCE` no existía en Render (revisado por el dueño); [runbook y plan de C-8b](despliegue-c-8.md), [contrato, 4.9](catalog-contract.md)):
- **Retirado de la API:** el interruptor `STORE_SOURCE`, `/products` (incluidos importar, exportar, edición masiva y fotos), `/product-images`, `/categories`, `/reviews` y las reseñas públicas, `/inventory/publications`, `GET /catalogs/:id/featured` y la cotización con `quoteToken`. Responden el 404 genérico. Unas 3 200 líneas de código y 1 650 de pruebas.
- **Retirado del panel:** los componentes de productos, importación, reseñas, categorías y «Publicar en catálogo», sin pantalla desde C-6 (unas 2 200 líneas), la plantilla `productos.xlsx` y los límites del proxy para importar. La ficha pública pierde el bloque de reseñas, que solo salía en el formato antiguo. `/dashboard/catalogos/…` sigue redirigiendo a `/dashboard/catalogo`.
- **Adaptado:** `/admin` cuenta como publicados los catálogos activos con al menos una referencia visible (la regla de la tienda) y añade `catalogs.visibleReferences`; «Cuentas con productos» cuenta las cuentas con referencias en Inventario.
- **Quedaba hasta C-8b:** el cierre de cuenta, el borrado de catálogo, la limpieza de archivos y la conversión de pedidos anteriores a C-4 seguían leyendo o borrando filas de las tablas antiguas. Lo retira el despliegue 1 de C-8b.
- **Fallo intermitente de `test:store-visibility-postgres`, resuelto:** era la prueba. Daba a cada variante un SKU aleatorio, y la búsqueda acepta cada palabra en cualquier parte de la clave (SKU incluido): un SKU con «000» traía otra referencia a «ref 000». Ahora los SKU son solo letras, la búsqueda se repite 25 veces y un caso reproduce la causa a propósito.
- **Pruebas:** API `npm.cmd test` 416/416 (borradas las de los módulos retirados; lista en [pruebas](testing.md)), 33 suites `test:*-postgres`, navegador del panel e `test:inventory-e2e`.

Catálogo C-7b, recibos de la tienda sin datos personales (09/12/2026, en `main`, `96841aa`; migración `20261209100000_store_operations` **aplicada** por el dueño el 09/12/2026, `migrate status` al día; [contrato, 7](catalog-contract.md#7-privacidad-y-seguridad), [runbook](despliegue-c-7b.md)):
- **Tabla nueva `store_operations`:** los recibos del borrado de catálogo, crear y publicar la tienda, destacados, categorías y «Mi negocio». Guardan solo identificadores, estados y cantidades (un CHECK lo exige). Un trigger rechaza todo `UPDATE` y solo permite `DELETE` en una cuenta cerrada.
- **Migración:** copia los recibos de la tienda de `compatibility_operations` sin datos personales y los borra de allí (los de cuentas cerradas solo se borran). Desactiva su trigger solo para ese borrado, dentro de la transacción, y comprueba las cuentas. Un trigger nuevo rechaza recibos de la tienda en esa tabla. Inventario y Garantías no cambian.
- **Código:** repetir una operación devuelve el mismo recibo; la pantalla vuelve a leer la tienda, la ficha o las categorías. El cierre de cuenta borra los recibos de la tienda. Las respuestas no cambian. Sin cambios en el frontend.
- **Despliegue simultáneo:** entre la migración y la API nueva *Live*, la API anterior no puede guardar la tienda ni «Mi negocio» (error genérico, sin cambios); todo lo demás sigue. Por eso el push va justo después de migrar.
- **Decisiones del dueño (09/12/2026):** acepta el trigger que rechaza recibos de la tienda en `compatibility_operations`. El `requestHash` con HMAC queda como deuda.
- **Regla nueva** en [Agents.md](../Agents.md): los recibos de idempotencia guardan identificadores, estados y cantidades, nunca datos personales.
- **Pruebas:** `test:c-7b-migration-postgres` (nueva, 10 etapas) y `store-operations.test.ts` (nueva) en `npm.cmd test` ([detalle](testing.md)).
- **PostgreSQL real** (17 local y desechable): las 33 suites `test:*-postgres` pasan. `test:store-visibility-postgres` falló una vez en la búsqueda «ref 000» y pasó las tres siguientes: intermitente y ajena a C-7b. `test:inventory-workbook-http-postgres` también pasa.
- **Comprobaciones:** API `tsc`, `npm.cmd test` 515/515 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-7, «Mi negocio» en Ajustes (08/12/2026, en `main`, `6980c9a`, **sin migración**; publicación confirmada por el dueño el 09/12/2026; [contrato, 4.7](catalog-contract.md)):
- **Una ficha por cuenta** con los datos del negocio. La tienda, las cotizaciones nuevas, los pedidos, Cartera y la regla de publicación la leen con una sola función del servidor.
- **Cuenta sin ficha:** todo sigue usando los datos de la tienda. Ajustes los propone, marcados como no guardados, y la ficha nace cuando el dueño guarda.
- **Catálogo:** Diseño ya no edita datos del negocio; muestra un resumen. El asistente pide solo lo que falta y lo guarda en la ficha.
- **Mensajes:** los recordatorios, los recibos de abono y el comprobante de un pedido dicen el nombre del negocio. Un número sin código solo se toma como colombiano si el negocio está en Colombia.
- **Cierre de cuenta y huérfanos:** el cierre borra la ficha y su logo; la limpieza de huérfanos no lo toca mientras se usa.
- **Despliegue simultáneo:** con el frontend nuevo y la API anterior, Mi negocio dice que se está publicando y el asistente pide todo. Con el frontend anterior y la API nueva, Diseño sigue guardando; si ya hay ficha, cambiar allí los datos del negocio responde un aviso claro.
- **Si hay que volver a la API anterior:** se leerían otra vez los datos guardados en la tienda, anteriores a la ficha. Una tienda creada con C-7 quedaría sin WhatsApp hasta volver a C-7 o escribirlo en Diseño.
- **Pruebas:** `test:business-profile-postgres` y `test:business-browser` (nuevas), y `verify-business-profile-ui.mjs` en `npm.cmd test` ([detalle](testing.md)).
- **Comprobaciones:** API `npm.cmd test` 512/512 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-6, pantalla Catálogo (R6) y tienda nueva (08/12/2026, en `main`, `da57b98`, **sin migración**; [contrato, 4.6 y 4.7b](catalog-contract.md)):
- **Tienda nueva:** un asistente de dos pasos la crea en borrador, con nombre, enlace propio, WhatsApp y plantilla. No se publica sin nombre y WhatsApp.
- **Pantalla:** Productos, Diseño, Banners y destacados, y Categorías, con vista previa de celular y computador. No edita datos del producto: cada fila abre su ficha en Inventario.
- **Retirado de la pantalla:** crear, editar, importar y publicar productos, y la lista de catálogos. Las direcciones anteriores redirigen. La API antigua y los componentes sin uso quedan para C-8. Las reseñas se quedan sin pantalla.
- **Pedidos:** la misma lista, en Vender → Pedidos.
- **Tienda pública:** busca también por la etiqueta de las variantes; nunca por SKU, código o IMEI.
- **Despliegue simultáneo:** con el frontend nuevo y la API anterior, Catálogo dice que se está publicando; Pedidos e Inventario siguen. Con el frontend anterior y la API nueva, «Crear catálogo» crea un borrador que se publica desde la pantalla nueva.
- **Si hay que volver a la API anterior:** las cotizaciones PDF de las tiendas con enlace propio fallarían, porque esa versión solo acepta un identificador UUID.
- **Pruebas:** `test:owner-store-postgres` y `test:store-browser` (nuevas), `verify-owner-store-ui.mjs` en `npm.cmd test`, y las suites de PostgreSQL y navegador ([detalle](testing.md)).
- **Comprobaciones:** API `npm.cmd test` 505/505 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-5, Inventario y Vender con tienda y ofertas (08/12/2026, en `main`, `02a1b8d`; **sin migración**; [contrato, 4.4](catalog-contract.md) y [rutas](inventory-v2-contract.md#910-mostrar-en-la-tienda-catálogo-c-5)):
- **API:** `POST /inventory/products/store-visibility` muestra u oculta hasta 100 referencias, y la lista y la ficha dicen si cada una sale en la tienda y por qué no. La lista filtra por `store`.
- **Inventario:** etiquetas, filtros, selección múltiple, interruptor y la sección Oferta de cada variante, con aviso antes de que un precio de lista deje una oferta en pausa.
- **Vender:** muestra el precio vigente, «Oferta» y el precio de lista tachado.
- **Pedidos:** al convertir, dice que se respeta el precio del pedido y muestra el del pedido y el de hoy. La pantalla no se rediseñó: eso es R3b, no C-6.
- **Despliegue simultáneo:** con la API nueva y el frontend anterior no cambia nada. Con el frontend nuevo y la API anterior, la parte de tienda y ofertas de Inventario no aparece, y el aviso de conversión sale sin los precios.
- Las 61 referencias siguen ocultas hasta que el dueño las muestre (D7).
- **Pruebas:** `test:store-visibility-postgres` y `test:store-offers-browser` (nuevas), las 30 suites `test:*-postgres`, las de navegador del panel y `test:inventory-e2e` (23 etapas).
- **Comprobaciones:** API `npm.cmd test` 498/498 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-4, la tienda pública sale del inventario (07/12/2026, en `main`, `1fa4c7f`; **sin migración**; [contrato, 4.4 a 4.8](catalog-contract.md)):
- **Tienda:** muestra las referencias elegibles con sus variantes, el precio vigente y el estado de existencias. Ninguna respuesta pública lleva el número de stock. Las reseñas no salen.
- **Pedidos:** la cotización y el pedido van por variante y con el precio que vio el cliente. La línea guarda la variante, y la conversión a venta la usa con el precio del pedido.
- **Interruptor:** `STORE_SOURCE=legacy` en la API volvía al código anterior. Retirado en C-8.
- **Frontend público:** «Desde», oferta y existencias en la tarjeta, selector de variante en el detalle y carrito por variante. Entiende también el formato anterior. El panel no cambia.
- **Rendimiento en local**, con 10 000 variantes en 2 500 referencias: 8 consultas fijas, unos 260 ms la lista por HTTP, 30 ms el detalle y 32 ms una cotización de 4 líneas. Con direcciones de foto de longitud real, la lista pesa 2,8 MB y comprimida 439 KB (gzip) o 412 KB (brotli).
- **Deudas:** la lista no tiene páginas, y la búsqueda por etiqueta de variante pasa a C-6, porque `searchKey` incluye el SKU y el código de barras ([contrato, 4.6](catalog-contract.md)).
- **Pruebas:** `test:store-inventory-postgres` (8 etapas), las 29 suites `test:*-postgres` y las de navegador de la tienda pública, con `--public-store` y las referencias visuales anteriores a C-1.
- **Comprobaciones:** API `tsc`, `npm.cmd test` 494/494 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-3, precio vigente único y ofertas en la API (07/12/2026, en `main`, `9879561`; **sin migración**; [contrato, 4.2 y 4.3](catalog-contract.md)):
- **`precioVigente`** (`catalog-api/src/services/current-price.ts`) es la única función que decide entre el precio de lista y la oferta. La usan Vender, el cobro, la conversión de pedidos, la tienda actual y las lecturas de Inventario.
- **Ofertas en la API:** `PUT /inventory/variants/:id/offer` y `POST /inventory/variants/:id/offer/remove` ([contrato de inventario, 9.9](inventory-v2-contract.md)). Sin pantalla hasta C-5.
- **Vender:** el precio de la línea es el vigente, la rebaja se mide contra él y la línea guarda `offerApplied`. `PRICE_CHANGED` detecta una oferta que empieza, vence o se pausa ([contrato de ventas, 16](sales-contract.md)).
- **Frontend, solo un arreglo:** tras `PRICE_CHANGED`, el ticket quedaba atascado hasta cambiar una línea. Ahora «Actualizar precios» lo vuelve a guardar.
- **Pruebas:** `test:offers-postgres` (10 etapas), las 28 suites `test:*-postgres` y las de navegador de Vender, precio rebajado, detalle de venta, Inventario y pedidos.
- **Comprobaciones:** API `tsc`, `npm.cmd test` 479/479 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-2, esquema del bloque (07/12/2026, en `main`, `bd6261b`; migración `20261207100000_catalog_block_schema` **aplicada** y verificada por el dueño; [contrato, 4.2 a 4.8](catalog-contract.md), [runbook](despliegue-c-2.md)):
- **Esquema:** `storeHidden` (existentes ocultas, nuevas visibles) y `featuredAt` en la referencia; oferta en el precio de la variante; `offerApplied` en la línea de venta; `store_category_settings` y `business_profiles`, vacías; un catálogo por dueño; variante, referencia, etiqueta y oferta en la línea de pedido; importes de los pedidos en `bigint`.
- **Sin cambios de comportamiento**, salvo que una cuenta con catálogo no puede crear otro. Los importes de los pedidos viajan como texto en `GET /orders/catalog/:catalogId` y en la respuesta del pedido público.
- **Conversión de pedidos:** la comparación del precio pasa a `BigInt`. Sin ese ajuste, toda conversión habría pedido confirmar un cambio de precio.
- **Oferta y precio de lista (decisión del dueño):** un trigger exige que la oferta sea menor que el precio de lista solo al crearla o cambiarla. Bajar el precio de lista se permite y la oferta deja de aplicar sin borrarse.
- **Pruebas:** `test:c-2-migration-postgres` (12 etapas), las 27 suites `test:*-postgres` y las de navegador de pedidos y ventas. El cliente de Prisma de `main` crea y lee pedidos sobre el esquema nuevo.
- **Comprobaciones:** API `tsc`, `npm.cmd test` 471/471 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-1b, borrado de catálogos y limpieza de imágenes (07/12/2026, en `main`, `79d0283`; **sin migración**; [contrato, 4.7c](catalog-contract.md)):
- **Eliminar catálogo definitivamente:** en la lista de catálogos y en «Tienda y diseño». Muestra qué se borra y pide escribir el nombre. Borra el catálogo con sus pedidos, productos, reseñas, banners y categorías, y encola sus imágenes. Se bloquea si un pedido ya es una venta. Clientes, ventas e inventario se conservan.
- **Imágenes sin uso:** en `/admin`, solo para el administrador de la plataforma. Lista los archivos que ninguna fila usa y borra, con confirmación, la lista recién vista ([detalle](product-image-orphan-report.md)).
- **Cierre de cuenta (4.15):** ya no se atasca si existe una publicación de inventario.
- **Pruebas:** `test:catalog-deletion-postgres` (7 comprobaciones; las 2 del cierre fallaban con el código anterior), `test:catalog-deletion-browser`, las 26 suites `test:*-postgres` y las de navegador del panel relacionadas.
- **Comprobaciones:** API `tsc`, `npm.cmd test` 471/471 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Catálogo C-1, correcciones de la tienda publicada (07/12/2026, en `main`, `74dfc4d`; **sin migración**; [detalle](catalog-diagnosis.md#4a-qué-corrige-c-1)):
- **Caída por ofertas:** si el precio del inventario bajaba hasta la oferta de un producto enlazado, toda la tienda respondía 500, aunque la oferta estuviera vencida. Ahora esa oferta se ignora y se usa el precio del inventario en la tienda, el carrito y el pedido. Una foto que falte en Storage tampoco tumba la página.
- **Existencias:** la API añade `availability` y el carrito dice «Disponible», «Últimas unidades» o «Agotado», sin número. `stock` sigue en las respuestas hasta C-4, porque el frontend anterior lo exige.
- **Cotización:** no bloquea filas y una venta en el local ya no la invalida. El alta del pedido conserva sus bloqueos.
- **Cierre de cuenta:** borra también las fotos del inventario, incluidas las de cuentas cerradas antes. Quitar una foto en Inventario borra su archivo.
- **Además:** las reseñas de un catálogo archivado dejan de ser públicas y se oculta «Publicar en la tienda».
- **Pruebas:** `test:public-store-postgres` (19 comprobaciones; 16 fallaban con el código anterior) y las 25 suites `test:*-postgres`; carrito, destacados, diseños y SEO del catálogo público; tarjetas y temas contra las [referencias grabadas antes](../catalog-generator/scripts/visual-baselines/README.md), donde solo cambia la frase del carrito; `test:inventory-e2e` (23) y las de navegador de inventario, unidades, garantía, compatibilidades, panel, clientes de pedidos, Vender y precio rebajado.
- **Comprobaciones:** API `tsc`, `npm.cmd test` 456/456 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Diagnóstico C-0 (07/12/2026, en `main`, `506dfdd`): [catalog-diagnosis.md](catalog-diagnosis.md), aprobado por el dueño. Solo documentación.

Mantenimiento T-2 (07/12/2026, en `main`, `a7c0cb4`; sin migración ni cambios visibles):
- **Prisma sin `.env`:** `catalog-api/prisma.config.ts` usa solo la `DATABASE_URL` de la terminal y no carga ningún archivo. Sin ella, `migrate`, `db` y `studio` se detienen con «Falta DATABASE_URL…»; `generate`, `validate` y `format` funcionan sin base. Cómo ponerla y borrarla: [migraciones](migrations.md) y cada runbook.
- **Dependencias:** fuera los cinco paquetes de Univer y `rxjs`, que solo usaba la hoja retirada en I-3 (98 paquetes menos en el lockfile, ninguna versión cambiada).
- **Pruebas:** pasan las 24 suites `test:*-postgres` y todas las de navegador, incluidas las que fallaban en `main` ([estado y causas](testing.md)). Las intermitentes (`test:units-browser` a 375 px y la cancelación de `test:sale-detail-browser`) leían la pantalla antes de que estuviera lista; no había un fallo del producto.
- **Comprobaciones:** API `npm.cmd test` 448/448 y `npm.cmd run build` (no existen scripts `lint` ni `typecheck`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`.

Ventas V-1, precio rebajado con motivo en Vender (04/12/2026, rama `v-1` sobre `main` en `07da38e`, con I-7; sin merge ni push; migración `20261206100000_sale_line_discount_reason` **no aplicada**; [contrato de ventas, sección 15](sales-contract.md#15-precio-rebajado-con-motivo-v-1); [runbook](despliegue-v-1.md)):
- **Migración aditiva (49.ª), sin relleno:** `"SaleLine"."discountReason"` (3 a 200 caracteres) y `"discountReasonCode"` (motivo rápido u `OTHER`), nulas, con dos CHECK (motivo solo con rebaja y nunca en un servicio; código conocido y con su texto). Ninguna regla de la base exige el motivo: la API publicada guarda descuentos sin él durante el despliegue.
- **API:** `PATCH /sales/:id` acepta `finalUnitPrice` por línea de producto y guarda `unitDiscount = precio de lista − precio final` (`unitDiscount` directo sigue valiendo, uno de los dos); toda rebaja de un producto exige motivo (`DISCOUNT_REASON_REQUIRED`); `PRICE_ABOVE_LIST`; `DISCOUNT_NOT_FOR_SERVICE` (los servicios siguen como en I-7); bajo el costo de referencia se acepta con `warnings: [BELOW_COST]` (también en `GET /sales/:id`). Mensajes en español para los tres códigos.
- **Frontend:** en Vender, el precio del producto se toca y abre «Precio final (c/u)» con el de lista como referencia, la vista previa de la rebaja, los chips de motivo («Otro» con texto) y el aviso naranja «Por debajo del costo ($ X)»; nada llega al borrador hasta «Aplicar». Sustituye a «Descuento por unidad». Detalle de la venta con la rebaja y su motivo por línea; Historial con «Con rebaja».
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable, puerto 55498): `test:price-cut-postgres`, nuevo, 15 etapas; la migración sobre 20 000 líneas de venta tardó 0,9 s (`prisma migrate deploy`, proceso incluido); la consulta previa del runbook se ejecuta antes y después. Pasan también las 21 suites anteriores salvo `test:inventory-workbook-http-postgres`, que falla igual en `main` (`app.listen is not a function`).
- **Ajustes de pruebas anteriores:** `test:services-postgres` manda el motivo en la rebaja de su producto (sin él, ahora `DISCOUNT_REASON_REQUIRED`); `test:sales-browser` espera la rebaja y «Sin motivo registrado» en lugar de «desc. $ 2.000 c/u» para un descuento anterior a V-1.
- **Comprobaciones:** API `npm.cmd test` 447/447 y `npm.cmd run build` (`tsc`; no existen scripts `lint` ni `typecheck`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (con `verify-price-cut-ui`) y `npm.cmd run build`. Navegador: `test:price-cut-browser` (nuevo, 7 bloques, 1440 y 375 px) y las 17 anteriores (`inventory`, `units`, `warranty`, `compatibilities`, `customer-sales`, `sales`, `sell`, `sell-v2`, `sale-detail`, `fiado`, `cartera`, `expenses`, `login`, `panel`, `dashboard`, `order-customers` e `import-flow`), correctas; `test:units-browser` falló una vez en su bloque de 375 px y pasó al repetirlo. `test:import-browser` (acaba en la portada) y `test:inventory-e2e` (falla en el registro: «invariant expected layout router to be mounted») fallan igual en `main`.

Inventario v2 I-7, Vender con variantes, categorías, escáner y servicios (03/12/2026, rama `i-7` sobre `main` en `e9d98a0`, sin merge ni push; migración `20261205100000_service_lines` **no aplicada**; [contrato, sección 9.8](inventory-v2-contract.md#98-i-7-implementada-vender-con-variantes-categorías-escáner-y-servicios); [runbook](despliegue-i-7.md)):
- **Migración aditiva (48.ª), sin relleno:** `"SaleLine"."listPrice"` (nula) con la CHECK `SaleLine_list_price_check` (0 a 1e12); `inventory_movement_unit_guard()` e `inventory_unit_counters_check()` sustituidas para que un servicio no tenga movimientos ni existencias (las reglas de I-5a no cambian).
- **API:** productos `SERVICE` (crear, variantes, filtro `kind=SERVICE`, nunca agotados ni con stock bajo); en el borrador, `lines[].unitPrice` solo para servicios (`PRICE_NOT_EDITABLE`, `SERVICE_PRICE_OUT_OF_RANGE`) con `listPrice` guardado; confirmar, entregar, cancelar, devolver y convertir pedidos sin existencias para servicios; `SERVICE_NO_STOCK` en movimientos y lotes; `kind` y `minimumStock` en `GET /inventory/search`.
- **Frontend:** Vender con una tarjeta por referencia (foto y rango de precio), fichas de variante, chips de categoría, búsqueda con `GET /inventory/search`, lector de código exacto (código de barras, SKU o IMEI) y el precio editable del servicio con «Precio de lista $ X»; vuelve a `GET /inventory/items` con una API anterior. Inventario: «Servicio» al agregar, chip «Servicios» y ficha sin existencias.
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable, puerto 55498): `test:services-postgres`, nuevo, 11 etapas; la migración sobre 10 000 artículos y 100 000 movimientos tardó entre 1,0 y 1,3 s según la vuelta (`prisma migrate deploy`, proceso incluido); la consulta previa del runbook se ejecuta antes y después. Pasan también `test:dashboard-postgres`, `test:inventory-postgres`, `test:inventory-batches-postgres`, `test:sales-postgres`, `test:expenses-postgres`, `test:scheduled-postgres`, `test:sale-payments-postgres`, `test:account-lock-postgres`, `test:sale-payments-api-postgres`, `test:receivables-schema-postgres`, `test:receivables-api-postgres`, `test:dashboard-receivables-postgres`, `test:inventory-v2-schema-postgres`, `test:inventory-v2-api-postgres`, `test:inventory-damaged-postgres`, `test:inventory-units-postgres` y `test:warranties-postgres`; `test:inventory-workbook-http-postgres` sigue fallando como antes (`app.listen is not a function`).
- **Ajustes de pruebas anteriores:** `test:sale-payments-postgres` y `test:inventory-v2-schema-postgres` reintentan el borrado de su carpeta temporal (en Windows fallaba con `EBUSY` después de pasar todas las etapas); `test:sell-browser` y `test:fiado-browser` responden 404 a `/inventory/products` y `/inventory/categories` (simulan una API anterior); `test:inventory-browser` espera el chip «Servicios» y crea un servicio.
- **Comprobaciones:** API `tsc`, `npm.cmd test` 446/446 y `npm.cmd run build` (no existe script `lint`); frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (con `verify-sell-catalog`) y `npm.cmd run build`. Navegador: `test:sell-v2-browser` (nuevo, 9 bloques, 1440 y 375 px) y las 15 anteriores (`warranty`, `units`, `inventory`, `compatibilities`, `sell`, `sale-detail`, `fiado`, `cartera`, `dashboard`, `panel`, `sales`, `customer-sales`, `order-customers`, `expenses` y `login`), correctas.

Inventario v2 I-6, garantías vendidas y reclamos (04/12/2026, rama `i-6` sobre `main` en `c83c9de`, sin merge ni push; migración `20261204100000_warranties` **no aplicada**; [contrato, sección 9.7](inventory-v2-contract.md#97-i-6-implementada-garantías-vendidas-y-reclamos); [runbook](despliegue-i-6.md)):
- **Migración aditiva (47.ª), sin relleno:** `sale_line_warranties` (por línea o por equipo, escrita al entregar), `warranty_claims` y `warranty_claim_events` (historial inmutable), `inventory_movements.warrantyClaimId` y el origen `WARRANTY`; cinco CHECK sustituidas solo para añadir casos.
- **API:** la entrega escribe la garantía con los días de la variante (0 días: ninguna); reclamos (abrir en o fuera de plazo, cambiar por otro igual por cantidad o por IMEI, rechazar con motivo, cerrar) bajo el bloqueo único por cuenta e idempotentes, sin venta ni dinero; garantías y reclamos en el detalle, filtro `claim=open` y la garantía en la búsqueda por IMEI.
- **Frontend:** «Garantía y reclamos» en el detalle de la venta (garantía por línea y por equipo, diálogos de reclamo, cambio con selector de equipo, rechazo, cierre e historial), «Con reclamo abierto» en Historial y la venta y garantía de un equipo vendido al buscar su IMEI en Inventario. «Enviar a servicio técnico» oculto hasta F4.
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable, puerto 55498): `test:warranties-postgres`, nuevo, 16 etapas; la migración sobre 10 000 artículos y 100 000 movimientos tardó entre 1,1 y 1,4 s según la vuelta (`prisma migrate deploy`, proceso incluido); la consulta previa del runbook se ejecuta antes y después. Pasan también `test:dashboard-postgres`, `test:inventory-postgres`, `test:inventory-batches-postgres`, `test:sales-postgres`, `test:expenses-postgres`, `test:scheduled-postgres`, `test:sale-payments-postgres`, `test:account-lock-postgres`, `test:sale-payments-api-postgres`, `test:receivables-schema-postgres`, `test:receivables-api-postgres`, `test:dashboard-receivables-postgres`, `test:inventory-v2-schema-postgres`, `test:inventory-v2-api-postgres`, `test:inventory-damaged-postgres` y `test:inventory-units-postgres`; `test:inventory-workbook-http-postgres` sigue fallando como antes (`app.listen is not a function`).
- **Comprobaciones:** API `npm.cmd test` 446/446 y `npm.cmd run build`; frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (con `verify-warranty-ui`) y `npm.cmd run build`. Navegador: `test:warranty-browser` (nuevo, 7 bloques, 1440 y 375 px) y las 14 anteriores (`units`, `inventory`, `compatibilities`, `sell`, `sale-detail`, `fiado`, `cartera`, `dashboard`, `panel`, `sales`, `customer-sales`, `order-customers`, `expenses` y `login`), correctas.

Inventario v2 I-5b, celulares por IMEI: interfaz (03/12/2026, rama `i-5b` sobre `main` en `35316ef`, sin merge ni push; **sin migración**; [contrato, sección 9.6](inventory-v2-contract.md#96-i-5b-implementada-celulares-por-imei-interfaz)):
- **Frontend:** Inventario con chips «Celulares» y «Accesorios», búsqueda por IMEI que abre el equipo, «Agregar producto» por cantidad o por unidad, pestaña «Equipos» (registrar por escaneo con repetidos y aviso de Luhn, estado, filtro e historial), averiados por equipo con la reposición del proveedor y «Convertir a por unidad». Vender: escanear un IMEI, la hoja «Elige los equipos» y `UNIT_NOT_AVAILABLE`. Pedidos con celular piden sus equipos. Detalle de la venta: IMEI por línea, devolución equipo por equipo y la de una venta anterior a la conversión.
- **API (dos commits aparte, sin migración):** la devolución registra con su IMEI el equipo de una línea vendida antes de la conversión (antes `UNIT_RETURN_UNSUPPORTED`); filtro `kind` en `GET /inventory/products` y `kind` en `GET /inventory/items`.
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable, puerto 55498): `test:inventory-units-postgres` (18 etapas, con `LEGACY_RETURN` y el filtro `kind`) y `test:sales-postgres` (24), correctos.
- **Comprobaciones:** API `npm.cmd test` 443/443 y `npm.cmd run build`; frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (con `verify-inventory-units-ui`) y `npm.cmd run build`. Navegador: `test:units-browser` (nuevo, 11 bloques, 1440 y 375 px), `test:inventory-browser` (con los chips nuevos), `test:compatibilities-browser`, `test:sell-browser`, `test:sale-detail-browser`, `test:fiado-browser`, `test:cartera-browser`, `test:dashboard-browser`, `test:panel-browser`, `test:sales-browser`, `test:customer-sales-browser`, `test:order-customers-browser`, `test:expenses-browser` y `test:login-browser`, correctos.

Inventario v2 I-5a, celulares por IMEI: esquema y API (03/12/2026, rama `i-5a` sobre `main` en `bc899d3`, sin merge ni push; migración `20261203100000_inventory_units` **no aplicada**; [contrato, sección 9.5](inventory-v2-contract.md#95-i-5a-implementada-celulares-por-imei-esquema-y-api); [runbook](despliegue-i-5a.md)):
- **Migración aditiva (46.ª):** tipo `InventoryUnitStatus`; tablas `inventory_units`, `inventory_unit_events` (inmutable, una fila por versión) y `sale_line_units`; `inventory_movements.unitId` con FK `(unitId, itemId)`; 3 CHECK, 8 funciones y 10 triggers (IMEI único por dueño en los dos huecos, transiciones permitidas, cada cambio con su evento, stock de una variante `UNIT` = unidades `AVAILABLE`, una unidad en una sola venta abierta). No reescribe filas.
- **API:** referencias `UNIT` (garantía 180 nueva, 30 usada o reacondicionada), alta de equipos por IMEI (Luhn avisa, IMEI repetido rechazado con su producto), conversión `QUANTITY` → `UNIT`, elección de equipos al confirmar y al convertir pedidos (`UNITS_REQUIRED`, `UNIT_NOT_AVAILABLE` con bloqueo), reserva, entrega, cancelación y devolución por unidad, averiados por unidad con la reposición del proveedor, equipos de una variante, búsqueda por IMEI o serial e historial del equipo. Los movimientos manuales y los lotes rechazan variantes `UNIT` (`UNIT_TRACKED`).
- **Frontend:** sin cambios (I-5b).
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable, puerto 55498): `test:inventory-units-postgres`, nuevo, 17 etapas; la migración sobre 10 000 artículos y 100 000 movimientos tardó entre 1,1 y 4,1 s según la vuelta (`prisma migrate deploy`, proceso incluido); la consulta previa del runbook se ejecuta antes y después. Pasan también `test:dashboard-postgres`, `test:inventory-postgres`, `test:inventory-batches-postgres`, `test:sales-postgres`, `test:expenses-postgres`, `test:scheduled-postgres`, `test:sale-payments-postgres`, `test:account-lock-postgres`, `test:sale-payments-api-postgres`, `test:receivables-schema-postgres`, `test:receivables-api-postgres`, `test:dashboard-receivables-postgres`, `test:inventory-v2-schema-postgres`, `test:inventory-v2-api-postgres` y `test:inventory-damaged-postgres`; `test:inventory-workbook-http-postgres` sigue fallando como antes (`app.listen is not a function`).
- **Ajustes de pruebas anteriores:** `test:inventory-damaged-postgres` aplica las migraciones posteriores a I-4 antes de comparar la deriva; `test:inventory-v2-api-postgres` y la prueba unitaria del resumen esperan `units`; `customer-sales.test.ts` espera las unidades de cada línea.
- **Comprobaciones:** API `npm.cmd test` 442/442 y `npm.cmd run build` (no existe script `lint`); frontend sin cambios: lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`, correctos.

Inventario v2 I-4, averiados (02/12/2026, rama `i-4` sobre `main` en `6d288a8`, sin merge ni push; migración `20261202100000_inventory_damaged_buckets` **no aplicada**; [contrato, sección 9.4](inventory-v2-contract.md#94-i-4-implementada-averiados); [runbook](despliegue-i-4.md)):
- **Migración aditiva (45.ª):** cubo en el libro (`AVAILABLE` por defecto), `TRANSFER` en dos filas por `transferId` (trigger diferido), contadores `damagedStock` y `atSupplierStock` con `stockVersion`, copia de la pérdida y del proveedor en las bajas; CHECK de tipo, saldo y rol sustituidas y cinco nuevas. No reescribe filas.
- **API:** `POST /inventory/variants/:id/buckets` (marcar averiado, reparar, enviar al proveedor, vuelve del proveedor, baja desde el proveedor, dar de baja), devoluciones dañadas que entran a averiado, los tres cubos en la lista y el detalle, filtro `damaged`, cifras nuevas en el resumen, archivo con los tres cubos en 0, y el historial publicado con la pérdida como cadena.
- **Frontend:** tarjeta y chip «Averiados», «Existencias por estado» con sus seis acciones y la pérdida antes de confirmar, historial con traslados y bajas, y «lo dañado pasa a averiados» al devolver.
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable, puerto 55510, eliminado al terminar): `test:inventory-damaged-postgres`, nuevo, 15 etapas; la migración sobre 10 000 artículos y 100 000 movimientos tardó entre 1,2 y 2,1 s según la vuelta (`prisma migrate deploy`, proceso incluido); la consulta previa del runbook se ejecuta antes y después. Pasan también `test:dashboard-postgres`, `test:inventory-postgres`, `test:inventory-batches-postgres`, `test:sales-postgres`, `test:expenses-postgres`, `test:scheduled-postgres`, `test:sale-payments-postgres`, `test:account-lock-postgres`, `test:sale-payments-api-postgres`, `test:receivables-schema-postgres`, `test:receivables-api-postgres`, `test:dashboard-receivables-postgres`, `test:inventory-v2-schema-postgres` y `test:inventory-v2-api-postgres`; `test:inventory-workbook-http-postgres` sigue fallando como antes (`app.listen is not a function`).
- **Ajustes de pruebas anteriores:** `test:sales-postgres` escribe con SQL los movimientos del esquema intermedio y concilia el libro por cubo; `test:inventory-v2-schema-postgres` aplica las migraciones posteriores a I-1 antes de comparar la deriva; `docs/sql/verify-sale-integrity.sql` admite la devolución dañada (`SALE_RETURN_DAMAGED`/`IN`) desde I-4.
- **Comprobaciones:** API `npm.cmd test` 433/433 y `npm.cmd run build`; frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`, correctos. Navegador: `test:inventory-browser` (con el bloque de averiados), `test:compatibilities-browser`, `test:sale-detail-browser` (un fallo intermitente en la cancelación, anterior a este cambio; pasó en las dos repeticiones), `test:sell-browser`, `test:cartera-browser`, `test:dashboard-browser`, `test:panel-browser` y `test:fiado-browser`, correctos.

Inventario v2 I-3, pantalla de Inventario (02/12/2026, rama `i-3` sobre `main` en `82c0efa`, sin merge ni push; **sin migración**; [contrato, sección 9.3](inventory-v2-contract.md#93-i-3-implementada-pantalla-de-inventario)):
- **Frontend:** `/dashboard/inventario` nueva según la maqueta R5: cifras, búsqueda con lector de código de barras, filtros, lista agrupada por referencia, ficha con Variantes, Existencias, Ficha y Movimientos, precio masivo con vista previa, agrupar con conflictos, categorías y ajuste rápido en móvil. «Editar en hoja de cálculo» retirado; `/dashboard/inventario/hoja` muestra un aviso. «Publicar en la tienda» usa el flujo actual.
- **API:** solo `GET /inventory/summary` (solo lectura), con pruebas unitarias y la etapa `SUMMARY` de `test:inventory-v2-api-postgres` (13 etapas, clúster PostgreSQL 17 local desechable).
- **Comprobaciones:** API `npm.cmd test` 431/431 y `npm.cmd run build`; frontend lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` (con `verify-inventory-v2-ui`) y `npm.cmd run build`, correctos. Navegador: `test:inventory-browser` (reescrita, 14 bloques), `test:compatibilities-browser` (desde la pestaña Ficha), `test:sell-browser`, `test:cartera-browser`, `test:dashboard-browser`, `test:panel-browser`, `test:sale-detail-browser` y `test:fiado-browser`, correctos.

Inventario v2 I-2, API (02/12/2026, rama `i-2` sobre `main` en `c56b5d9`, sin merge ni push; **sin migración**; [contrato, sección 9.2](inventory-v2-contract.md#92-i-2-implementada-api)):
- **Rutas nuevas** bajo `/api/inventory`: categorías (crear, renombrar, reordenar, eliminar si no está en uso), referencias (lista agrupada con filtros, detalle, crear con su primera variante, editar, archivar sin existencias), variantes (crear y editar con `dataVersion` y versión de términos), agrupar, búsqueda rápida (`GET /search`) y precio masivo (`POST /prices`). `GET /inventory/items` gana `imageUrl`, opcional.
- **Decisiones del dueño (02/12/2026):** al agrupar, las compatibilidades se copian a cada variante con eventos `COPIED_FROM`, sin retirar conjuntos (el esquema no permite un conjunto por referencia sin migración); los recibos de idempotencia van en `compatibility_operations` con un `resourceKind` propio.
- **PostgreSQL real** (clúster PostgreSQL 17 local desechable, puerto 55510, eliminado al terminar): `test:inventory-v2-api-postgres`, nuevo, 12 etapas con tres dueños; la búsqueda con 10 000 variantes tarda 27,6 ms («13pro») y 12,1 ms («marmol»). También pasan `test:dashboard-postgres`, `test:inventory-postgres`, `test:inventory-batches-postgres`, `test:sales-postgres`, `test:expenses-postgres`, `test:scheduled-postgres`, `test:sale-payments-postgres`, `test:account-lock-postgres`, `test:sale-payments-api-postgres`, `test:receivables-schema-postgres`, `test:receivables-api-postgres`, `test:dashboard-receivables-postgres` y `test:inventory-v2-schema-postgres`. `test:inventory-workbook-http-postgres` sigue fallando como antes (`app.listen is not a function`).
- **Comprobaciones:** API `tsc`, `npm.cmd run build` y `npm.cmd test` 429/429 (con `inventory-v2.test.ts` y `inventory-v2.routes.test.ts`; no existe script `lint`); frontend sin cambios: lint (las 4 advertencias de siempre), `tsc --noEmit`, `npm.cmd test` y `npm.cmd run build`, correctos.

## Pendientes vigentes

- **Ventas F0d (reglas e interfaz):** publicadas en `main` (`b177f12`) con su migración aplicada, según el responsable. No se verificó desde esta sesión.
- **Venta de prueba entregada y después cancelada (`29b2435…`)**, de la prueba en producción del 24/11/2026: no se corrige. La consulta previa la muestra como diagnóstico.
- **Gastos F1b:** en `main` (`1450a71`) con la migración aplicada según el responsable. Falta anotar el resultado de Render, Vercel y la prueba de humo del [runbook](despliegue-f1b.md). El cierre del 26/11/2026 (meses futuros hasta 12 meses con fechas «Proyectado» calculadas en la lectura, «Terminados» en «Administrar» y la cabecera en dos filas) está en el árbol de trabajo, sin commit; no cambia el esquema. Fuera de F1b: soportes (F1c), avisos por WhatsApp (F3) y la frecuencia «quincenal» (una quincena son dos fijos mensuales). `openapi.json` incluye las rutas de F1b y `GET /expenses/overview`, pero todavía no el resto de endpoints de F1a.
- **Integridad de ventas:** siguen sin respaldo en base de datos las sumas de líneas frente a totales y la inmutabilidad de líneas confirmadas.
- **Compatibilidades:** su migración se instala sin errores dentro de la cadena completa (ensayo de ventas del 24/11/2026), pero falta probar en PostgreSQL aislado sus restricciones, triggers diferidos y concurrencia. Los incrementos 2 a 5 del diseño no están aprobados. La API todavía no devuelve el ID de la relación existente cuando detecta un duplicado.
- **Ventas:** el listado devuelve como máximo 50 ventas, sin paginación ni filtros. No existe acción para descartar un borrador. Sigue sin retirarse la venta sintética `fb13793c` desplegada ([detalle](customer-sales-history.md)).
- **Pagos de la venta F2a-1:** en `main` (`b2cbacf`), migración pendiente de aplicar con el [runbook](despliegue-f2a-1.md).
- **F2a-2a, bloqueo único por cuenta:** en `main` (`96dd2c7`).
- **F2a-2b, API de pagos:** en `main` (`e03630d`). Necesita F2a-1 aplicada. La confirmación del cierre de cuenta la envía la pantalla de F2a-3b.
- **F2a-3a, Nueva venta:** en `main` (`e28655d`). Necesita F2a-1 y F2a-2b desplegadas antes (envía `payments`). Las tarjetas siguen sin fotos: la lista de inventario no trae URL de imagen y hace falta un cambio de API.
- **F2a-3b, Historial y detalle:** en `main` (`19cf72c`, subido a `origin/main` el 27/11/2026). Necesita F2a-1 y F2a-2b en producción, igual que F2a-3a; el resultado del despliegue en Vercel no se verificó desde esta sesión. Resuelve el cobro del resto de una venta con anticipo y la confirmación del cierre de cuenta. Pendiente:
  - pagos obligatorios al confirmar: resuelto en F2a-3c (en `main`) con la decisión del dueño del 27/11/2026: la conversión crea una venta confirmada con anticipo de 0 y ya no entrega;
  - reintento de la conversión y reemplazo por el mismo método: resueltos en F2a-4 (en `main`, `d1c8a3b`);
  - la lista general muestra las 50 ventas más recientes (límite de la API); el filtro de cliente sí pagina.
- **Posible traba de la publicación de inventario contra el cierre de cuenta** (anterior y fuera de F2a-2a): ver el [contrato de pagos, 15.A](sales-payments-cartera-contract.md#15-correcciones-del-planificador).
- **`test:inventory-postgres`:** corregido en I-1 (`9e712db`, rama `i-1`).
- **Inventario v2 I-2:** en `main` (`82c0efa`), sin migración. Falta, si se quiere, el conjunto de compatibilidades por referencia, con su migración.
- **Inventario v2 I-3:** en `main` (`6d288a8`).
- **Inventario v2 I-5a:** en `main` (`35316ef`), con su migración aplicada en producción según el responsable (03/12/2026).
- **Bloque de Catálogo:** manda el [contrato](catalog-contract.md) y la numeración de su sección 9. C-1 está en `main` (`74dfc4d`). C-1b está en `main` (`79d0283`), sin migración. C-2 está en `main` (`bd6261b`), con su migración aplicada y verificada por el dueño el 07/12/2026 ([runbook](despliegue-c-2.md)). El dueño confirmó ese día que sus 6 catálogos están borrados. C-3 está en `main` (`9879561`), sin migración. C-4 está en `main` (`1fa4c7f`), sin migración: la tienda lee del inventario, las respuestas ya no llevan `stock` y «Últimas unidades» usa el umbral final. C-5 (Inventario y Vender) está en `main` (`02a1b8d`), sin migración. C-6 (Catálogo) está en `main` (`da57b98`), sin migración. C-7 («Mi negocio») está en `main` (`6980c9a`), sin migración. C-7b (recibos de la tienda) está en `main` (`96841aa`), con su migración aplicada por el dueño el 09/12/2026 ([runbook](despliegue-c-7b.md)). C-8 (retirar lo antiguo) está en `main` (`b2a2b27`), sin migración ([runbook](despliegue-c-8.md)). C-8b, despliegue 1 (el código deja de usar las tablas antiguas), está en `main` (`3dbab4b`), sin migración, con Render y Vercel en verde según el dueño ([runbook](despliegue-c-8b.md)). El despliegue 2 de C-8b (migración que elimina las tablas), que cierra el bloque, queda **en pausa** hasta después de la fase de Inventario I-8 (decisión del dueño del 09/12/2026); después, S-1. Decidido por el dueño el 09/12/2026: C-8b en dos despliegues; el primero también retira las rutas de catálogos sin uso en el panel, y `dashboard-summary` se alinea con la elegibilidad de la tienda en un commit propio.
- **Deudas de C-6:** las métricas de `/admin` siguen contando como publicados los catálogos con `products` antiguos, así que una tienda del inventario no cuenta. El aviso «Verificación de correo» del panel no tiene prueba de navegador: la única que lo miraba se retiró con la pantalla anterior de productos.
- **Decisiones del dueño (08/12/2026):** el enlace de la tienda queda fijo después de crearla. Las reseñas se quedan sin pantalla hasta su propia fase.
- **Deuda de C-1b:** resuelta en C-7b (rama `c-7b`): los recibos del borrado de catálogos pasan a `store_operations`.
- **Deudas de C-7:** los números locales de WhatsApp de países distintos de Colombia (hoy se escriben con `+`). Los recibos de crear y publicar la tienda anteriores a C-7 guardan el nombre y el WhatsApp: los limpia la migración de C-7b. Las columnas del negocio en `catalogs` siguen para las cuentas sin ficha.
- **Deuda de C-7b:** el `requestHash` de los recibos es un sha-256 del cuerpo de la petición, que puede incluir nombre y WhatsApp; un teléfono se puede adivinar por fuerza bruta. Pasarlo a un HMAC con secreto del servidor queda pendiente (decisión del dueño del 09/12/2026). Hoy se borra con el cierre de cuenta.
- **Seguridad S-1 (pendiente, sin empezar; siguiente fase de seguridad tras C-8; decisión del dueño del 09/12/2026):** que el cierre de cuenta borre o anonimice los datos personales de los recibos de ventas (`SaleOperation`), pagos (`sale_money_operations`), garantías (`compatibility_operations`, `WARRANTY_CLAIM_*`), gastos (`expense_operations`) y abonos de Cartera. Probablemente exige migración, porque varias de esas tablas no admiten cambios. Detalle en el punto siguiente.
- **Recibos con datos personales fuera de la tienda (encontrados en C-7b, sin cambiar; los corrige S-1):** los de Ventas (`SaleOperation.responseSnapshot`) y los de pagos de ventas (`sale_money_operations`) guardan la venta entera, con el nombre y el teléfono del cliente y los IMEI de sus unidades. Los de Garantías (en `compatibility_operations`) guardan el motivo que da el cliente y los de resolución, en texto libre. Los de Gastos guardan la descripción y el proveedor; los abonos de Cartera, la nota del método y la referencia. Ninguno se borra con el cierre de cuenta.
- **Ventas V-2 (pendiente, sin empezar):** al editar en Vender un borrador creado desde un pedido, las líneas del pedido conservan su precio y las nuevas usan el vigente ([contrato de ventas, 17](sales-contract.md#17-borrador-de-un-pedido-editado-en-vender-v-2-pendiente)).
- **Pedidos R3b (pendiente):** rediseño de la pantalla de Pedidos. No forma parte de C-6.
- **Ventas V-1:** rama `v-1` (sobre I-7), sin publicar. Orden: el dueño aplica la migración con el [runbook](despliegue-v-1.md) y después autoriza el push. Fuera de V-1: rebaja al total, cambiar la rebaja de una venta confirmada, ofertas (Catálogo), reportes de rebajas y límites configurables.
- **Inventario v2 I-8a (fotos para todas las variantes):** rama `i-8a`, sobre `main` (`299b33e`), sin publicar y **con migración aditiva** `20261210100000_inventory_product_images` ([contrato, 9.12](inventory-v2-contract.md#912-i-8a-implementada-fotos-para-todas-las-variantes)). Orden: el dueño aplica la migración con el [runbook](despliegue-i-8a.md) y después autoriza el push inmediato. Después, el despliegue 2 de C-8b. Fuera de I-8a: recortar fotos y paginar la tienda pública.
- **Deuda de I-8a:** retirar `inventory_products.primaryImageId` (columna, FK y trigger de I-2) en una migración posterior. Ningún código la lee ni la escribe desde I-8a; el `PATCH` del panel anterior se traduce a una foto general.
- **Inventario v2 I-8b (alta rápida con variantes):** en `main` (`299b33e`), empujada el 09/12/2026 con autorización del dueño, **sin migración** ([contrato, 9.11](inventory-v2-contract.md#911-i-8b-implementada-alta-rápida-con-variantes-sku-automático-y-edición-masiva)). Lleva también el commit de documentación de C-8b (`6fc7916`).
- **Deuda para F2c (decisión del dueño del 09/12/2026):** que todas las entradas de stock guarden su costo en el movimiento: el alta inicial de I-8b, la entrada manual y la compra. Necesita una migración aditiva. Hoy, el alta inicial usa el costo de referencia de la variante y lo guarda solo en el recibo; la entrada manual no guarda costo.
- **Inventario v2 I-7:** en `main` (`07da38e`), publicada según el responsable (04/12/2026). Fuera de I-7: ofertas, pedidos en el diseño nuevo, recibos (F5b), catálogo y Cartera.
- **Inventario v2 I-6:** en `main` (`e9d98a0`), con su migración aplicada en producción según el responsable. Fuera de I-6: servicio técnico (F4, `IN_SERVICE` reservado) y garantía del proveedor (F2c).
- **Inventario v2 I-5b:** en `main` (`c83c9de`), sin migración.
- **Inventario v2 I-4:** rama `i-4`, sin publicar. Orden: el dueño aplica la migración con el [runbook](despliegue-i-4.md) y después autoriza el push. Las dependencias de Univer se quitaron en T-2.
- **Inventario v2 I-1:** rama `i-1`, sin publicar. Orden: el dueño aplica la migración con el [runbook](despliegue-i-1.md) y después autoriza el push. Las partes de la clave sin interfaz (atributos, código de barras, marca) ya la actualizan por trigger; su edición llega en I-2.
- **Cierre de cuenta:** bloquea si hay pedidos sin resolver. Decidido (contrato de pagos, corrección C): las ventas `CONFIRMED` sin entregar, los saldos a favor y el dinero por devolver solo avisan en una vista previa y el dueño confirma. Se implementa en F2a-2.
- **Validación con PostgreSQL real** de ventas, clientes y compatibilidades, con volumen representativo y EXPLAIN.
- **Mantenimiento T-3 (pendiente, sin empezar; decisión del dueño del 09/12/2026):** arreglar el generador de OpenAPI para que reproduzca `catalog-api/openapi.json` (hoy desfasado, por ejemplo en los campos de cotización `nit` y `quotationTerms`, y mantenido a mano desde C-8), y quitar la dependencia sin uso `@supabase/server` en un commit propio. Sin cambios funcionales.
- **Pruebas de la API y `.env`:** resuelto en T-1 (en `main`, `fc4348e`). Falta que el dueño compruebe a qué base apuntaba `catalog-api/.env`: hasta T-1, las 6 pruebas de movimientos de `inventory.test.ts` ejecutaban `pg_advisory_xact_lock` (sin leer ni escribir filas) contra esa `DATABASE_URL`. Desde T-2 (rama `t-2`), los comandos de Prisma tampoco cargan `.env`.
- **Restos de la hoja retirada:** `catalog-generator/lib/free-workbook-restore.mjs` y `lib/workbook-reading.ts` solo los usan sus pruebas, y la API `/inventory/workbook` sigue publicada sin pantalla. Retirarlos es una decisión aparte.
- **Cartera:** F2-2, F2-3, F2-4a y F2-4b en `main` (`4ac6ff2`); F2-4c en la rama `f2-4c`, sin publicar. Ninguna lleva migración. Pendiente: anular un cruce de saldo a favor sobre una deuda inicial (sin ruta), «Debo» (F2c) y recordatorios (F3).
- **Sin cambios desde el corte anterior:** revisión jurídica de retención y anonimización, sitemap, auditoría WCAG, revocación de JWT, CSP, observabilidad, CI y staging.

Reglas de trabajo: [Agents.md](../Agents.md). Decisiones: [decisiones](decisiones.md).
