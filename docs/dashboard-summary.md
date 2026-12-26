# Resumen de Inicio: `GET /api/dashboard/summary`

Endpoint privado y de solo lectura con las cifras de la pantalla de Inicio, calculadas en el servidor.

- **Propietario:** siempre el de la sesión; ningún parámetro lo cambia.
- **Formato:** importes en COP como strings decimales calculados con BigInt, fechas en ISO 8601 y días de calendario de `America/Bogota`.
- **Caché:** `Cache-Control: private, no-store`.

Código:
- `catalog-api/src/routes/dashboard.routes.ts`
- `catalog-api/src/services/profit.ts` (**la única regla de utilidad**: `profitOf` y `rangeFigures`)
- `catalog-api/src/services/dashboard-period.ts` (periodos y su periodo anterior)
- `catalog-api/src/services/dashboard-purchases.ts` (Compras, F2c-6: aparte de la utilidad)
- `catalog-api/src/services/dashboard-summary.ts` (validación, definiciones y presentación)
- `catalog-api/src/repositories/dashboard-summary.repository.ts` (SQL)

## Petición y errores

| Caso | Respuesta |
| --- | --- |
| `?days=7`, `30` o `90` (por defecto `7`) | 200 con el resumen; `salesSeries` tiene exactamente `days` puntos |
| `?periodo=hoy`, `ayer`, `7d`, `mes` o `mes_anterior` (por defecto `hoy`, R2b) | 200; `period` trae las cifras de ese periodo |
| `?desde=AAAA-MM-DD&hasta=AAAA-MM-DD` (días de Bogotá, ambos incluidos; R2b) | 200; `period.key` es `rango` |
| Rango incompleto, invertido, anterior al año 2000, de más de 366 días o que pasa de hoy; o rango junto con `periodo` | 400 `INVALID_DASHBOARD_QUERY` |
| Sin sesión o sesión expirada | 401, formato del middleware de autenticación |
| `days` con otro valor, parámetros desconocidos (incluido `ownerId`), repetidos o anidados | 400 `INVALID_DASHBOARD_QUERY` |
| Fallo de base de datos | 500 `DASHBOARD_UNAVAILABLE`. El log solo lleva el código, sin detalles ni datos personales. |

## Respuesta

```json
{
  "success": true,
  "generatedAt": "2026-11-25T17:00:00.000Z",
  "today": { "date": "2026-11-25", "salesTotal": "0", "salesCount": 0, "yesterdaySalesTotal": "0" },
  "period": { "key": "hoy", "from": "2026-11-25", "to": "2026-11-25", "salesTotal": "0", "salesCount": 0, "costOfSales": "0", "grossProfit": "0", "expensesTotal": "0", "netProfit": "0",
              "salesWithoutCostCount": 0, "undelivered": { "count": 0, "total": "0" },
              "previous": { "from": "2026-11-24", "to": "2026-11-24", "salesTotal": "0", "salesCount": 0, "costOfSales": "0", "grossProfit": "0", "expensesTotal": "0", "netProfit": "0" } },
  "month": { "salesTotal": "0", "costOfSales": "0", "salesWithoutCostCount": 0, "expensesTotal": null, "estimatedProfit": "0",
             "previousMonth": { "salesTotal": "0", "expensesTotal": null, "estimatedProfit": "0" } },
  "attention": { "lowStockCount": 0, "outOfStockCount": 0, "pendingOrdersCount": 0, "scheduledDueSoonCount": 0, "scheduledOverdueCount": 0, "serviceRemindersCount": 0, "serviceAbandonCount": 0, "payablesOverdueCount": 0, "payablesDueSoonCount": 0 },
  "salesSeries": [{ "date": "2026-11-19", "total": "0" }],
  "recent": [{ "kind": "SALE", "id": "…", "status": "DELIVERED", "total": "100000", "at": "…", "customerName": null }],
  "setup": { "hasInventoryItems": false, "hasPublishedCatalog": false, "hasSales": false, "hasPurchases": false },
  "purchases": { "invested": "0", "paid": "0", "purchasesCount": 0, "previous": { "invested": "0", "paid": "0", "purchasesCount": 0 } },
  "payables": { "balance": "0", "suppliers": 0,
                "overdue": { "count": 1, "total": "5000", "suppliers": 1, "items": [{ "supplierId": "…", "name": "…", "count": 1, "total": "5000", "dueDate": "2026-11-20" }] },
                "dueSoon": { "count": 0, "total": "0", "suppliers": 0, "items": [] } },
  "receivables": { "debtTotal": "0", "debtCustomers": 0, "overdueTotal": "0", "overdueCount": 0, "pendingOrderBalance": "0", "creditTotal": "0" },
  "modules": { "expenses": true, "scheduledExpenses": true, "receivables": true, "purchases": true }
}
```

## Definiciones

**Día y periodos**
- **Día:** fecha de calendario en Bogotá. Las fechas se guardan en UTC, así que, por ejemplo, las 23:59:59.999 de Bogotá caen en el día siguiente en UTC pero cuentan en el día de Bogotá.
- **Mes:** del día 1 del mes actual de Bogotá hasta hoy, ambos incluidos.
- **Mes anterior:** el mes de calendario anterior completo, tenga 28, 29, 30 o 31 días.

**Periodo elegido (`period`, R2b)**

| Periodo | Días | Se compara con |
| --- | --- | --- |
| `hoy` | Hoy | Ayer |
| `ayer` | Ayer | El día anterior |
| `7d` | Hoy y los 6 días anteriores | Los 7 días previos |
| `mes` | Del día 1 a hoy | Los mismos días del mes anterior (del 1 al 21 con del 1 al 21). Si ese mes es más corto, hasta su último día |
| `mes_anterior` | El mes de calendario anterior completo | El mes completo previo a ese |
| Rango | De `desde` a `hasta` | Los mismos N días justo antes |

- **Utilidad bruta** (`grossProfit`) = `salesTotal − costOfSales`. **Utilidad neta** (`netProfit`) = `grossProfit − expensesTotal`.
- Una sola función, `rangeFigures`, suma los días que devuelve el SQL. Con ella se calculan `period`, su periodo anterior, `today`, `month` y `previousMonth`. Por eso los días de un mes suman lo mismo que el mes. «Ganancia del mes» de Servicio técnico usa la misma `profitOf` y la misma fecha de venta.
- `undelivered`: ventas confirmadas en el periodo que siguen sin entregar. **No están en ninguna cifra**; el desglose solo las menciona.
- `today`, `month` y `previousMonth` se conservan para Vender y para un panel anterior.

**Ventas y devoluciones**
- **Ventas de un día:** suma del `total` histórico de las ventas **entregadas** ese día (`DELIVERED` o `RETURNED`, por `deliveredAt`), **menos** el valor de las devoluciones registradas ese día.
  - **Cambio de R2b:** antes contaban el día de la confirmación, aunque no se hubieran entregado. Las ventas que se cobran y entregan en el mismo momento no cambian.
  - Una venta `CONFIRMED` cuenta cuando se entrega. `CANCELLED` y `DRAFT` nunca cuentan.
  - Si una fila antigua no tuviera `deliveredAt`, se usa `confirmedAt`.
- **Valor de una devolución:** Σ `(unitPrice − unitDiscount) × receivedQuantity` de sus líneas, tomado de la instantánea de la línea de venta.
  - Es exacto: un CHECK garantiza `lineTotal = (unitPrice − unitDiscount) × quantity`, y el descuento solo existe por línea.
  - Es el valor de venta devuelto, no un reembolso: el contrato de Ventas no registra pagos.
  - Se resta el día de la devolución, aunque la venta sea de otro día o de otro mes, así que un día o un mes pueden quedar en negativo.
- `salesCount`: ventas entregadas en el día o periodo (las devoluciones no restan unidades).
- `salesSeries`: un punto por día del rango, del más antiguo a hoy, con `"0"` en los días sin actividad.

**Costo y utilidad**
- `costOfSales` del periodo: Σ `unitCost × quantity` de las líneas de las ventas entregadas en el periodo, más los costos de las órdenes de taller sin cobro que terminaron en él, **menos** Σ `unitCost × resellableQuantity` de las devoluciones registradas en el periodo.
- `supplierReturnLoss` (F2c-8, solo en `period` y `period.previous`): lo que los proveedores no reconocieron de la mercancía devuelta, `value − amount` de las devoluciones vigentes con `returnedOn` en el periodo. **Ya está dentro de `costOfSales`**; se da aparte para el desglose. Las devoluciones revertidas no cuentan ningún día.
- `writeOffLoss` (F2c-8, solo en `period` y `period.previous`): el costo copiado (`lossTotal`) de las bajas de inventario registradas en el periodo, por el día de Bogotá de `createdAt`. **Ya está dentro de `costOfSales`.** No cuenta las unidades que un cliente devolvió dañadas, porque su costo ya se perdió ese día; una baja sin costo no suma. Regla completa: [contrato de Compras, 24.1](purchases-contract.md#241-la-pérdida).
  - Lo revendible vuelve al inventario y deja de ser costo de venta.
  - Lo dañado mantiene su costo, que es una pérdida.
  - Las líneas sin `unitCost` no suman costo, y cada venta con al menos una de esas líneas cuenta una vez en `salesWithoutCostCount`. Se informa para el mes actual y para el periodo elegido.
- `expensesTotal`: gastos `CONFIRMED` (F1a) por `expenseDate`; los anulados y los pendientes no cuentan.
  - Activo desde la integración de F1a (`DASHBOARD_MODULES.expenses = true` en `dashboard-summary.ts`): lee la tabla `expenses` de la migración `20261125000000_operating_expenses`. Con el interruptor apagado vale `null` y `modules.expenses` es `false`.
- `estimatedProfit` (de `month`) es la utilidad neta: `salesTotal − costOfSales − (expensesTotal ?? 0)`. Puede ser negativo.

**Atención, recientes y configuración**
- `lowStockCount`: artículos con `minimumStock > 0` y `0 < stock ≤ minimumStock`.
- `outOfStockCount`: artículos con `stock = 0`.
- `pendingOrdersCount`: pedidos `PENDING` sin anonimizar de cualquier catálogo del dueño, incluidos los archivados.
- `scheduledDueSoonCount` y `scheduledOverdueCount` (F1b): pagos programados `PENDING` con vencimiento entre hoy y hoy + 7, y antes de hoy. Nunca suman en ventas, costos, gastos ni utilidad. El resumen solo los lee; Inicio llama antes a `POST /api/expenses/scheduled/sync` y, si falla, muestra lo que ya existe.
- `serviceRemindersCount` y `serviceAbandonCount` (F4-6): órdenes en «Listo» a las que toca recordar y las que ya pasaron los días de abandono, con los días de Ajustes. Una orden cuenta en una sola de las dos.
- `recent`: las 5 últimas ventas con confirmación, en cualquier estado salvo `DRAFT` y por `confirmedAt`. Incluye las canceladas, con su `status`. `customerName` es la instantánea o, en ventas antiguas, el nombre heredado.
- `setup.hasPublishedCatalog`: catálogo activo, no archivado y con al menos un producto activo, la misma regla que las métricas de admin.
- `setup.hasSales`: alguna venta con confirmación en cualquier estado.

**Cartera (F2-3, bloque opcional `receivables`)**
- Son las cifras de `GET /api/receivables/summary`, con la misma función (`readReceivablesSummary`, `catalog-api/src/services/receivables.service.ts`) y la misma consulta (`summarySql`), dentro de la misma transacción del resumen.
- El día es el de Bogotá según el reloj de la base (`CURRENT_TIMESTAMP`).
- `debtTotal` («Te deben») y `debtCustomers`: saldo de las ventas `TRACKED` entregadas con cliente y de las deudas iniciales activas; las ventas `LEGACY` nunca entran.
- `overdueTotal` y `overdueCount`: lo vencido (vencimiento anterior a hoy) y cuántos clientes («cuentas») tienen algo vencido.
- `pendingOrderBalance` (pedidos por cobrar) y `creditTotal` (saldo a favor) van aparte y no suman en «Te deben».
- Viene con `modules.receivables: true`. Un cliente debe funcionar sin el bloque: una API anterior no lo envía.
- Importes como cadena. Nunca suman en ventas ni en utilidad.

**Compras (F2c-6, bloques opcionales `purchases` y `payables`)**
- `purchases.invested`: total, con flete, de las compras registradas con `purchasedOn` en el periodo. Una anulada no cuenta en ningún día.
- `purchases.paid`: lo pagado de contado en esas compras, más los abonos del periodo, menos los revertidos en él. Puede ser negativo.
- `purchases.previous`: lo mismo en el periodo anterior de `period`.
- `payables.balance` y `suppliers`: lo que se debe **hoy**, igual que `GET /payables`. No depende del periodo ni se compara.
- `payables.overdue` (vence antes de hoy) y `payables.dueSoon` (de hoy a hoy + 7): cuántas deudas, cuánto suman, a cuántos proveedores y hasta tres de ellos, por vencimiento. Una deuda sin vencimiento no entra. `attention.payablesOverdueCount` y `payablesDueSoonCount` repiten los conteos.
- `purchases.returned` (F2c-7): lo devuelto a proveedores con `returnedOn` en el periodo, sin las devoluciones revertidas: `total`, `credited`, `refunded` y `returnsCount`. **No baja `invested`.** Lo pagado con saldo a favor o con una devolución no cuenta en `paid`: no es dinero.
- `payables.credit` (F2c-7): el saldo a favor de hoy con todos los proveedores.
- `setup.hasSupplierDebts` (F2c-7): alguna deuda inicial con un proveedor; la tarjeta de Compras sale también con ella.
- `setup.hasPurchases`: alguna compra en cualquier estado.
- Vienen con `modules.purchases: true`. **Nunca suman ni restan en la utilidad.** Ejemplo con números: [contrato de Compras, 22.1](purchases-contract.md#221-definiciones).

## Consultas por petición

Número fijo de sentencias, todas en una transacción `READ ONLY` con aislamiento `RepeatableRead`, de modo que todas las cifras salen de la misma instantánea:
1. `SET TRANSACTION READ ONLY`
2. `SET LOCAL statement_timeout = '3000ms'`
3. `SELECT CURRENT_TIMESTAMP`, el reloj de la base, que también da `generatedAt`.
4. El resumen: una sola consulta SQL con CTE que agrega por día en PostgreSQL y devuelve `jsonb`, con los importes como `numeric::text`. Lee dos ventanas de días: la de siempre (gráfica y meses) y la del periodo con su comparación. Un rango antiguo no obliga a leer los años intermedios.
5. Con el módulo de gastos activo (hoy lo está), una consulta más sobre `expenses`.
6. Con el módulo de cartera activo (F2-3), el resumen de Cartera (`summarySql`), en la misma instantánea.
7. Con el módulo de compras activo (F2c-6), una consulta más sobre compras, abonos y deudas.

No hay N+1. Todas las tablas propias se filtran por el dueño como parámetro (13 apariciones en el resumen y 1 en gastos).

## Ensayo y EXPLAIN

`'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:dashboard-postgres`, después de `npm.cmd run build`. Solo admite una base local `catalogo_test`.

**Qué comprueba**, sobre las 39 migraciones en un esquema desechable:
- bordes de las 23:59:59.999 y las 00:00 de Bogotá;
- meses de 28, 29, 30 y 31 días;
- canceladas y borradores excluidos;
- devoluciones en otro día y otro mes;
- ventas sin costo e importes mayores que 2^53;
- tres cuentas aisladas, una de ellas nueva y sin datos;
- el módulo de gastos sobre filas reales de F1a (confirmados y anulados), con bordes de mes de Bogotá y aislamiento por dueño;
- EXPLAIN.

**Resultado del 25/11/2026**, con 200 000 ventas, 20 000 de ellas del dueño:
- Dueño con 20 000 ventas y rango de 90 días: **43 ms**. Para `hasSales` el planificador elige una lectura secuencial que se detiene en la primera fila (0,011 ms).
- Cuenta sin ventas: **0,37 ms**, sin lectura secuencial de `"Sale"`. `hasSales` y `recent` filtran con `status IN (…)` para poder usar el índice `("userId", status, "createdAt")`.

**Resultado de R2b (21/12/2026)**, con los mismos volúmenes: rango de 90 días, **35 ms**; un año completo con su comparación, **52 ms**; cuenta sin ventas, 0,5 ms y sin lectura secuencial de `"Sale"`.

**Índice propuesto (no aplicado; desde R2b la ventana de ventas va por la fecha de entrega, así que este índice ya solo serviría a `recent`):** `CREATE INDEX CONCURRENTLY "Sale_userId_confirmedAt_idx" ON "Sale" ("userId", "confirmedAt")`. Convertiría en lecturas de rango la ventana de ventas y `recent` (`ORDER BY confirmedAt DESC LIMIT 5`), que hoy filtran por `userId` y ordenan en memoria. Con los volúmenes medidos no hace falta. Conviene revisarlo si una cuenta pasa de unas 100 000 ventas.

**Desde F4-5 (rama `f4-5`):** el cobro de una orden de servicio es una venta entregada y cuenta como cualquier otra. Los costos internos de las órdenes **sin cobro** (canceladas, o entregadas por $ 0) restan de la utilidad el día en que la orden terminó, sin sumar al número de ventas. Si un repuesto de esas órdenes no tiene costo conocido, la orden cuenta en «ventas sin costo» ([contrato de Servicio técnico, 21.4](service-contract.md#214-órdenes-sin-cobro-con-repuestos-usados)).
