# Inventario independiente

## Hoja de cálculo libre y edición en cuadrícula (retiradas)

> **Retirada en I-11 (15/12/2026).** La cuadrícula, la hoja y `/inventory/workbook` ya no existen: ver [Importar / Exportar Excel](inventory-v2-contract.md#919-i-11-implementada-importar--exportar-excel-se-retira-la-hoja). Lo que sigue es historial.

**Retirada en I-3** (la ruta muestra un aviso; dependencias quitadas en T-2). `/dashboard/inventario/hoja` usaba Univer: celdas, títulos y organización libres, fórmulas, formato, arrastre, pestañas, filtros, ordenación y búsqueda. `Guardar hoja` conserva el documento completo en la cuenta, sin guardado por cada tecla. Esta hoja todavía no interpreta columnas ni crea productos o movimientos. El reconocimiento de los datos del vendedor será una fase posterior. Ver [implementación y verificación de la hoja libre](inventory-workbook.md).

La edición estructurada descrita abajo permanece en `/dashboard/inventario/lotes`. No confundir guardar un documento libre con aplicar sus datos al stock.

## Ampliación: modo tradicional y hoja de cálculo

El [contrato de edición masiva, XLSX/CSV y planificación](inventory-sheet-contract.md) especifica la ampliación estructurada aprobada. Está implementada localmente en `/dashboard/inventario/lotes`, junto con edición tradicional de datos y ficha comercial. La [verificación específica](inventory-sheet-verification.md) documenta las pruebas anteriores; los E2E iniciales por sí solos no acreditaban esa ampliación. Ambas interfaces estructuradas usan el mismo núcleo, ficha comercial compartida con futuras Ventas, clasificación por fila, preview persistida, confirmación explícita, lotes atómicos y recibos durables.

Datos del producto y ficha comercial se editan separados de los conteos. Un cambio 8→12 registra un ajuste +4; 12→7, un ajuste -5, conservando el conteo final y los snapshots actuales del ledger. No se cambia el significado existente de `ADJUSTMENT.quantity`, que representa la existencia final contada.

La herramienta estructurada anterior, ahora en `/dashboard/inventario/lotes`, abre con cinco filas vacías editables; `Agregar fila` amplía el espacio y `Cargar productos existentes` trae una página para editar. `Guardar cambios` envía las filas para validarlas y muestra la revisión; `Confirmar guardado` aplica todo junto. Las filas nuevas completamente vacías no se envían como productos. Este flujo mantiene columnas de negocio conocidas y es distinto del nuevo documento libre.

La ampliación incluye modelo, migración nueva, operaciones de lote, ambos modos, archivos y pruebas con PostgreSQL y autenticación reales. No hay reemplazo completo del inventario, borrado por filas omitidas ni sincronización automática con Google Sheets. Cuotas, atomicidad, identificación y comportamiento ante filas inválidas quedan detallados en el contrato. Ventas continúa sin implementar hasta la revisión de estos resultados.

## Implementación actual y verificación previa

La verificación con PostgreSQL, API, frontend, autenticación y navegador reales está documentada en [Inventario: E2E local real](inventory-e2e.md), incluido el alcance de reintentos tras recargar y la propuesta pendiente de retención tras cierre de cuenta.

Primera versión: productos propios por cuenta, una bodega implícita, SKU único por propietario, existencia mínima y movimientos con motivo e historial paginado. Los productos nacen con saldo cero; el saldo inicial se carga mediante una entrada. Las cantidades son unidades enteras entre 0 y 2147483647. Una salida no puede dejar saldo negativo. El ajuste establece la cantidad final contada, incluso cero.

## Arquitectura y futura integración

`InventoryItem` pertenece al usuario y existe sin catálogo. No reutiliza `Product.stock`: ese campo sigue siendo informativo y los pedidos conservan su política actual, sin reservas ni descuentos automáticos. No hay sincronización entre ambos módulos.

La futura integración debe vincular productos comerciales a un artículo de inventario mediante una relación explícita y una migración aditiva. Varios catálogos podrían publicar el mismo artículo; no se debe duplicar su saldo. Ventas deberá registrar movimientos utilizando un identificador estable del evento y definir cuándo descontar, cancelar o devolver antes de habilitar automatismos. No se añade una relación provisional que presuponga esas decisiones.

## Contrato privado

Todas las rutas exigen la sesión existente. El frontend usa el proxy same-origin con protección de origen y cookie HttpOnly. El propietario se obtiene del JWT verificado, nunca del cuerpo. Las respuestas no se cachean.

- `GET /api/inventory/items?page=1&q=texto`: 24 artículos por página, búsqueda por nombre o SKU y total filtrado.
- `POST /api/inventory/items`: `{ id, name, sku, minimumStock }`; UUID generado por el cliente para recuperar reintentos, incluidos reintentos simultáneos. El SKU conserva la normalización existente a mayúsculas; el límite de 80 caracteres se verifica también después de normalizar.
- `GET /api/inventory/items/:id/movements?page=1`: historial de 24 movimientos por página.
- `POST /api/inventory/items/:id/movements`: `{ key, type, quantity, reason }`; `type` es `IN`, `OUT` o `ADJUSTMENT`, `key` es un UUID por operación.

Los movimientos bloquean la fila del artículo del propietario dentro de la transacción. La actualización del saldo y el historial se confirman juntos. Antes de crear artículos o movimientos se bloquea al propietario con `FOR SHARE` y se comprueba que la cuenta siga abierta; el cierre de cuenta utiliza un bloqueo exclusivo compatible con esta coordinación. La misma clave y contenido recuperan el movimiento anterior; cambiar el contenido con la misma clave produce conflicto. La pantalla conserva las claves de operaciones sin confirmar incluso al cambiar de producto, formulario o borrador; solo descarta una clave tras confirmar esa operación. Ante un resultado de red incierto, reintentar sin cambiar los campos; después de recargar la página, consultar primero el historial antes de registrar otra operación. Una clave nueva representa una operación nueva.

La búsqueda interpreta `%`, `_` y `\` como texto literal, sin comodines SQL. Los errores de escritura aparecen junto al formulario correspondiente y seleccionar un producto lleva el foco al encabezado de sus movimientos.

No se ofrece borrado ni edición del historial. Los movimientos no guardan datos de clientes. Los motivos deben describir la operación, sin información personal.

## Migración y despliegue

Migración original `20261117000000_inventory`: crea dos tablas y sus restricciones; no copia ni modifica existencias del catálogo. Se conserva sin cambios. La migración adicional `20261118000000_inventory_movement_consistency` añade un CHECK que verifica la aritmética de cada movimiento y exige cantidades positivas en entradas y salidas. Usa bigint en los cálculos para evitar desbordamientos al validar valores Int y una transacción para evitar cambios parciales si la validación falla. Estas restricciones SQL no se representan en el modelo Prisma 6.

Ambas se ensayaron en PostgreSQL 17 local, dentro de esquemas únicos y con datos ficticios conservados. Se reprodujeron las 25 migraciones y se comprobó que Prisma no detecta diferencias con `schema.prisma`. No se consultó ni migró la base configurada en `.env`, ni producción. No requiere variables ni dependencias nuevas. [Informe actual de verificación](inventory-verification.md).

Con autorización para publicar: respaldar y verificar el destino, aplicar las migraciones pendientes mediante el procedimiento del proyecto, generar Prisma y desplegar la API antes del frontend. Probar aislamiento entre dos cuentas, reintentos simultáneos, salidas concurrentes y rollback en PostgreSQL de desarrollo antes de publicar.

Para revertir la aplicación, retirar la versión nueva y conservar las tablas y datos. No borrar tablas con movimientos registrados. No se automatiza una migración destructiva de reversión.

## Límites y verificación

Las pruebas `src/services/inventory.test.ts` cubren validación, cálculo, aislamiento por propietario, paginación, reintentos, conflicto de clave y rollback mediante un doble transaccional. No acreditan bloqueos ni concurrencia real de PostgreSQL. La primera versión no incluye varias bodegas, costos, valorización, importación ni integración con ventas o catálogos.

La verificación adicional actual incluye concurrencia en PostgreSQL real y navegador con API simulada; sus comandos, límites y resultados están en el [informe](inventory-verification.md). La siguiente sección conserva los resultados anteriores a restaurar las herramientas locales.

### Verificación local del 17 de noviembre de 2026

- `npm run prisma:generate`: correcto tras permitir la descarga del motor; no ejecuta migraciones.
- `npm run lint` en frontend: sin errores; cuatro advertencias existentes sobre imágenes en componentes públicos.
- `npm test` en frontend: 17 comprobaciones aprobadas del importador y proxy existentes; no son pruebas de navegador del inventario.
- Pruebas específicas de inventario: siete aprobadas, incluyendo HTTP local con Express. Se ejecutaron mediante un preload temporal de `typescript.transpileModule`, usando TypeScript ya instalado en frontend; el runner `tsx` habitual no arranca por ausencia del binario de esbuild. No se instalaron dependencias.
- Comprobación de tipos de ambos proyectos mediante `typescript.createProgram` y `getPreEmitDiagnostics`, con sus `tsconfig.json` y `noEmit`: sin diagnósticos. No existen scripts independientes `typecheck`; la API tampoco tiene script `lint`.
- `npm test` en API: bloqueado antes de ejecutar las pruebas por el binario faltante de esbuild. Un intento general con preload alternativo tampoco acredita la suite: no reproduce la resolución de imports `.js` a TypeScript ni los subprocesos `tsx` usados por pruebas existentes.
- `npm run build` en API: bloqueado por el ejecutable faltante `@typescript/typescript-win32-x64/lib/tsc.exe`.
- `npm run build` en frontend: bloqueado por el SWC nativo faltante que requiere Turbopack. `npm run build -- --webpack` también falla por el archivo faltante `typescript/lib/_tsc.js`.
- No se ejecutaron migraciones, conexiones a PostgreSQL, pruebas de concurrencia real ni pruebas de navegador del inventario. Los builds completos quedan pendientes de reparar la instalación local de herramientas, sin cambiar versiones de dependencias.

Archivos del cambio: esquema Prisma y migración nueva, `src/schemas/inventory.schema.ts`, `src/services/inventory-calculation.ts`, `src/repositories/inventory.repository.ts`, `src/routes/inventory.routes.ts`, `src/services/inventory.test.ts`, registro en `src/app.ts` y `scripts/test.cjs`, página `app/dashboard/inventario/page.tsx`, enlace en `app/dashboard/layout.tsx` y este documento. Se conservó la entrada de pruebas preexistente para el reporte de imágenes huérfanas en `scripts/test.cjs`.
