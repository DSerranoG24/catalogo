# Matriz de pruebas y comprobaciones

Referencia del 25 de octubre de 2026. Ejecutar desde el paquete indicado, con Node.js `24.x` y dependencias del lockfile instaladas mediante `npm ci`. En PowerShell usar `npm.cmd`. No conectar pruebas a producción ni tomar `.env` como prueba del destino.

## Aislamiento: ninguna prueba de la API se conecta a una base real

Desde el 30/11/2026 (rama `t-1`) lo garantiza el código, no solo la costumbre ([`local-database-guard.ts`](../catalog-api/src/testing/local-database-guard.ts)):

- **Ningún `.env`.** En los procesos de prueba, todo archivo `.env` o `.env.*` es invisible: no existe para `fs.existsSync` y su lectura falla. Ni Prisma Client (que carga el `.env` de `catalog-api` si se generó allí) ni `dotenv` pueden cargarlo.
- **`DATABASE_URL` local o nada.** Antes de que una prueba importe Prisma, una guarda aborta con `LOCAL_DATABASE_GUARD: …` si `DATABASE_URL` no apunta a `localhost`, `127.0.0.1` o `::1` (tampoco admite `?host=` ni `?hostaddr=`). El mensaje nunca muestra la URL.
- **Pruebas unitarias sin base.** `npm.cmd test` ([test.cjs](../catalog-api/scripts/test.cjs)) quita del entorno heredado las variables de la API y fija `DATABASE_URL=postgresql://unit-tests@127.0.0.1:1/no_database_for_unit_tests` (en ese puerto no escucha nadie), un `JWT_SECRET` aleatorio y un Storage en `127.0.0.1:9`. Una consulta que escape de un doble falla, no conecta.
- **Dobles estrictos.** Un doble de base de datos (`new Proxy(prisma, …)`) lanza un error ante cualquier propiedad que no intercepta, incluidos `$queryRaw`, `$executeRaw` y los bloqueos de asesoría. Una prueba de la suite rechaza cualquier doble que reenvíe al cliente real (`Reflect.get(_target, …)`).
- **Ensayos PostgreSQL (`test:*-postgres`).** Su primera importación es la guarda: exigen además `ALLOW_LOCAL_DB_TESTS=1`, bloquean `.env`, sustituyen los secretos del shell por valores de prueba y validan otra vez la URL que reciben por la entrada estándar (base `catalogo_test` en loopback).

### Cómo ejecutar cada tipo

| Tipo | Comando (desde `catalog-api`) | Necesita |
|---|---|---|
| Unitarias e HTTP con dobles | `npm.cmd test` | Nada más: ni `.env` ni base. |
| Una sola prueba unitaria | `npm.cmd test -- src/services/inventory.test.ts` (se suma a la lista) | Igual que la anterior. |
| Compilación | `npm.cmd run build` | Cliente de Prisma generado. |
| Ensayo PostgreSQL | `npm.cmd run build`, después `$env:ALLOW_LOCAL_DB_TESTS = "1"` y `'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' \| npm.cmd run test:sales-postgres` (o el ensayo que toque) | Un PostgreSQL local y desechable con la base `catalogo_test`. Cada ensayo crea su propio esquema y lo borra al terminar. |
| Ensayo sin script npm | `'…/catalogo_test' \| node dist/scripts/verify-<nombre>-postgres.js [argumentos]`, con `ALLOW_LOCAL_DB_TESTS=1` | Ídem. `verify-catalog-theme` y `verify-catalog-highlights` exigen como argumento una ruta terminada en `catalog-theme-postgres-results.json` o `catalog-highlights-postgres-results.json`. |

Para un clúster desechable en Windows: `initdb -D <carpeta temporal> -U postgres --auth=trust`, `pg_ctl -D <carpeta> -o "-p 55498 -h 127.0.0.1" start`, `createdb -h 127.0.0.1 -p 55498 -U postgres catalogo_test`; al terminar, `pg_ctl stop` y borrar la carpeta.

**Estado del 30/11/2026** (clúster PostgreSQL 17 local): pasan `test:account-lock-postgres`, `test:dashboard-postgres`, `test:expenses-postgres` (15), `test:inventory-batches-postgres` (10), `test:sales-postgres` (24), `test:sale-payments-postgres`, `test:sale-payments-api-postgres` y `test:scheduled-postgres`. El 01/12/2026 (F2-2) se añadió `test:receivables-api-postgres`, que también pasa.

**Desde I-1 (01/12/2026, rama `i-1`):** `test:inventory-postgres` vuelve a pasar (12 etapas): crea sus datos previos con SQL explícito. `test:sales-postgres`, `test:sale-payments-postgres` y `test:expenses-postgres` también escriben con SQL los artículos que crean antes de aplicar las migraciones posteriores. Regla: un ensayo que escribe en un esquema intermedio no usa el cliente de Prisma actual en las tablas que cambian después (el cliente nombra todas sus columnas). Nuevo: `test:inventory-v2-schema-postgres` (esquema de Inventario v2, 11 etapas, dos dueños y 10 000 artículos de un tercero).

**Desde I-4 (02/12/2026, rama `i-4`):** `test:inventory-damaged-postgres` (averiados, 15 etapas): migración sobre 10 000 artículos y 100 000 movimientos, la consulta previa del runbook antes y después, CHECK, el `INSERT` de la API publicada, cada transición, pérdidas, devolución dañada, suma del libro por cubo, reintentos y aislamiento. `test:sales-postgres` escribe con SQL los movimientos de su esquema intermedio (el cliente nombra las columnas de I-4) y `test:inventory-v2-schema-postgres` aplica las migraciones posteriores a I-1 antes de comparar la deriva.

**Desde I-2 (02/12/2026, rama `i-2`):** `test:inventory-v2-api-postgres` (API de Inventario v2, 12 etapas): categorías, referencias con variantes, agrupar con compatibilidades copiadas, búsqueda por modelo, diseño, SKU y código de barras, precio masivo con conflicto de versión sin aplicación parcial, reintentos idempotentes, aislamiento entre cuentas, rutas publicadas y `EXPLAIN ANALYZE` de la búsqueda con 10 000 variantes. Las 13 suites anteriores siguen pasando.

Fallan igual en `main`, sin relación con la guarda:
- `verify-catalog-theme-postgres`: `LOCAL_DATABASE_IDENTITY`;
- `verify-catalog-highlights-postgres`: `ISOLATED_SCHEMA`;
- `verify-platform-metrics-postgres`: `CONFIRMATION_DATABASE_CLOCK`;
- `test:inventory-workbook-http-postgres`: `app.listen is not a function`;
- `verify-order-idempotency-postgres`: falla al cargar `session-version`.

## Comandos y alcance

| Paquete / comando | Prerrequisitos | Qué verifica / persistencia |
|---|---|---|
| API: `npm.cmd test` | Dependencias y cliente Prisma generado. Sin `.env` ni base (sección anterior). | Suite declarada por [test.cjs](../catalog-api/scripts/test.cjs): esquemas, servicios, repositorios, HTTP loopback, autorización, PDF y límites. Usa dobles estrictos de persistencia/transacciones; no certifica PostgreSQL real ni Storage remoto. |
| API: `npm.cmd run build` | Cliente Prisma generado (`npm.cmd run prisma:generate`). | TypeScript mediante `tsc`; no ejecuta compras ni migraciones. |
| Frontend: `npm.cmd run lint` | Dependencias instaladas. | ESLint; no verifica interacción o persistencia. |
| Frontend: `npm.cmd run build` | Configuración local válida. | Compilación Next y TypeScript; no acredita conectividad de producción. |
| Frontend: `npm.cmd test` | Dependencias instaladas. | [Lector y proxy](../catalog-generator/scripts/verify-product-import.mjs): 17 grupos actuales. XLSX real, límites, cancelación de workers y handler Next; sin PostgreSQL. Genera una plantilla temporal. |
| Frontend: `npm.cmd run test:import-flow` | Dependencias instaladas. | [Flujo](../catalog-generator/scripts/verify-product-import-flow.mjs): 22 grupos actuales, lector/transporte simulados, estados, lotes, aviso, identificación y exclusión de rechazos. Sin navegador ni base real. |
| Frontend: `npm.cmd run test:import-browser` | Build previo; Chrome/Edge local y OpenSSL de Git for Windows según las rutas del script; puertos 4328/4329 libres. | [Navegador](../catalog-generator/scripts/verify-product-import-browser.mjs): Chromium, worker XLSX y proxy reales contra API HTTPS simulada loopback. No usa PostgreSQL ni Storage real. Prueba selección, reporte, aviso, continuación, errores, reintentos y móvil. |
| Frontend: `node scripts/verify-public-seo.mjs` | Build específico y puertos 4317/4318 libres; seguir [preparación SEO](../catalog-generator/docs/public-seo.md#verificación-local-sin-producción). | [SEO](../catalog-generator/scripts/verify-public-seo.mjs): peticiones HTTP y HTML sin ejecutar JS de navegador; API loopback simulada, metadata, ausencia, timeout y fallback OG. No prueba tarjetas de WhatsApp reales. |
| API: `verify-order-idempotency-postgres` | Como los demás ensayos PostgreSQL (sección anterior): `ALLOW_LOCAL_DB_TESTS=1` y la URL loopback de `catalogo_test` por la entrada estándar. Ya no se ejecuta con `npm.cmd test -- …`: esa suite fija una base que no existe. | [Integración optativa](../catalog-api/src/scripts/verify-order-idempotency-postgres.ts): API HTTP local y Prisma/PostgreSQL reales; crea y limpia sus fixtures. Hoy falla al cargar `session-version` (también en `main`). |

El [documento de pruebas de API](../catalog-api/docs/testing.md) conserva el workaround de Windows para `os.userInfo`. Un sandbox puede impedir CDP en Chromium; distinguir ese fallo de infraestructura de una aserción del producto antes de declarar un resultado.

## Otros scripts disponibles

La API declara `dev`, `start`, `contracts:generate`, `prisma:generate`, `prisma:migrate`, `prisma:migrate:deploy` y `prisma:studio`; el frontend declara `dev` y `start`. Son herramientas de desarrollo/operación, no pruebas. `contracts:generate` modifica el contrato generado y no cubre aún todas las rutas/respuestas. Las migraciones y Studio pueden modificar datos: no ejecutarlos como comprobaciones inocuas.

No hay scripts independientes `typecheck` en ninguno de los paquetes; ambos builds incluyen TypeScript. La API no declara `lint`. No instalar herramientas para suplir estos scripts durante una verificación.

La validación de esquema, `migrate status`, reproducción de migraciones, `migrate diff`, inspección de las cinco CHECK y restauración se ejecutan por separado en base aislada con el [procedimiento de migraciones](migrations.md#cómo-verificar-antes-de-aplicar). Prisma diff no acredita las CHECK no representadas por PSL.

## Evidencia y límites

| Método | Evidencia disponible y límite |
|---|---|
| Suite habitual de API | 81 pruebas aprobadas en el bloque previo de mejoras del importador. Dobles y HTTP local; no reinterpretarlas como 81 pruebas de PostgreSQL. |
| PostgreSQL real de idempotencia | Ensayo histórico del 23 de octubre: diez migraciones y tres CHECK, concurrencia y restauración. No certifica la versión actual del verificador ampliado con cotizaciones. Véase [historial](historial/2026-10-23-idempotencia.md). |
| PostgreSQL real del importador | Cierre comunicado de seis escenarios, incluidos concurrencia, edición manual y rollback por fila, antes del lector. No hay un script dedicado de ese ensayo en el repositorio; no inventar un comando reproducible ni afirmar su repetición en esta sesión. Véase [contrato](product-import.md). |
| Lector/flujo/navegador del importador | Último bloque: 17/22 grupos y verificador Chromium aprobados. Navegador contra API simulada; no acredita integración completa con PostgreSQL. |

Cada entrega debe registrar comando exacto, resultado, fecha, método y lo no verificado. Los resultados de bloques anteriores se conservan como [historial](historial/README.md), sin sustituir sus cifras.

## Verificación manual pendiente

- Excel de escritorio, Safari/Firefox, dispositivos físicos y tecnologías de asistencia; la prueba móvil automatizada no equivale a auditoría WCAG.
- Flujo completo de compra con API y PostgreSQL reales en entorno aislado, incluido pedido sin cotización y recuperación por idempotencia.
- Cachés/tarjetas de WhatsApp y conectividad real de imágenes, revisadas tras despliegue autorizado.
- Configuración efectiva de Render/Vercel, versión publicada, secretos y logs que pudieran contener query tokens: revisión operativa autorizada, sin imprimir valores sensibles.
- Retención/anonimización y limpieza Storage: son trabajo pendiente de producto/operación, no capacidades verificadas por estas suites.
