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
| Ensayo PostgreSQL | `npm.cmd run build`, después `$env:ALLOW_LOCAL_DB_TESTS = "1"` y `'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' \| npm.cmd run test:sales-postgres` (o el ensayo que toque) | Un PostgreSQL local y desechable con la base `catalogo_test`. Cada ensayo crea su propio esquema y lo borra al terminar. Todos tienen script npm. `test:catalog-theme-postgres` y `test:catalog-highlights-postgres` admiten una ruta para el informe, terminada en `catalog-theme-postgres-results.json` o `catalog-highlights-postgres-results.json`. |

Para un clúster desechable en Windows: `initdb -D <carpeta temporal> -U postgres --auth=trust`, `pg_ctl -D <carpeta> -o "-p 55498 -h 127.0.0.1" start`, `createdb -h 127.0.0.1 -p 55498 -U postgres catalogo_test`; al terminar, `pg_ctl stop` y borrar la carpeta.

**Estado del 30/11/2026** (clúster PostgreSQL 17 local): pasan `test:account-lock-postgres`, `test:dashboard-postgres`, `test:expenses-postgres` (15), `test:inventory-batches-postgres` (10), `test:sales-postgres` (24), `test:sale-payments-postgres`, `test:sale-payments-api-postgres` y `test:scheduled-postgres`. El 01/12/2026 (F2-2) se añadió `test:receivables-api-postgres`, que también pasa.

**Desde I-1 (01/12/2026, rama `i-1`):** `test:inventory-postgres` vuelve a pasar (12 etapas): crea sus datos previos con SQL explícito. `test:sales-postgres`, `test:sale-payments-postgres` y `test:expenses-postgres` también escriben con SQL los artículos que crean antes de aplicar las migraciones posteriores. Regla: un ensayo que escribe en un esquema intermedio no usa el cliente de Prisma actual en las tablas que cambian después (el cliente nombra todas sus columnas). Nuevo: `test:inventory-v2-schema-postgres` (esquema de Inventario v2, 11 etapas, dos dueños y 10 000 artículos de un tercero).

**Desde I-4 (02/12/2026, rama `i-4`):** `test:inventory-damaged-postgres` (averiados, 15 etapas): migración sobre 10 000 artículos y 100 000 movimientos, la consulta previa del runbook antes y después, CHECK, el `INSERT` de la API publicada, cada transición, pérdidas, devolución dañada, suma del libro por cubo, reintentos y aislamiento. `test:sales-postgres` escribe con SQL los movimientos de su esquema intermedio (el cliente nombra las columnas de I-4) y `test:inventory-v2-schema-postgres` aplica las migraciones posteriores a I-1 antes de comparar la deriva.

**Desde I-2 (02/12/2026, rama `i-2`):** `test:inventory-v2-api-postgres` (API de Inventario v2, 12 etapas): categorías, referencias con variantes, agrupar con compatibilidades copiadas, búsqueda por modelo, diseño, SKU y código de barras, precio masivo con conflicto de versión sin aplicación parcial, reintentos idempotentes, aislamiento entre cuentas, rutas publicadas y `EXPLAIN ANALYZE` de la búsqueda con 10 000 variantes. Las 13 suites anteriores siguen pasando.

**Desde C-8b despliegue 2 (10/12/2026, rama `c-8b-2`):** 38 suites `test:*-postgres` (nueva: `test:c-8b-migration-postgres`). Pasan 37; falla `test:scheduled-postgres`, igual que en `main` (T-3). `test:c-8b-code-postgres` aplica ahora la migración real (`createMigratedSchema` acepta `holdBack` y `release()`); también se ejecutó con el cliente de Prisma de `main` para comprobar la API publicada con la migración aplicada.

**Desde I-10b (14/12/2026, rama `i-10b`, sin migración):** `test:simple-compatibilities-postgres` pasa de 10 a 16 etapas con las compatibilidades creadas junto con el producto o las variantes ([contrato, 9.16](inventory-v2-contract.md#916-i-10b-implementada-compatibilidades-al-crear-el-producto-o-las-variantes)). Su salida trae dos tiempos nuevos: `quickUsualMs` (100 variantes con 5 modelos) y `quickModelsMs` (100 con 10, el máximo).

**Desde I-10 (11/12/2026, rama `i-10`, sin migración):** nueva `test:simple-compatibilities-postgres` (10 etapas): agregar por id y por nombre nuevo (crea marca y modelo con sus eventos), repetición idempotente, quitar (WITHDRAWN con motivo) y volver a agregar (VERIFIED), historial, búsqueda «A37» y «Samsung A37» en Inventario y en Vender («Motorola A37» no), una pendiente heredada («sin confirmar» y «Confirmar»), tienda solo por nombres y alias de los verificados, también con la marca delante (nunca SKU, código ni `searchKey`), 100 variantes en una operación (~1,1 s en local; la repetición, 7 ms) y el tope de 101. `test:store-inventory-postgres` sube el tope de consultas de 11 a 12 (la de modelos compatibles). Pasan también inventory-v2-api, inventory-v2-schema, public-store, store-visibility, owner-store, quick-create, inventory-units, product-images, services, offers, s-2-receipts, c-8b-code y catalog-theme. Unidades: API 435/435 (nueva `item-compatibilities.test.ts`); panel `npm test` con la nueva `verify-item-compatibilities-ui.mjs` (se retiraron `verify-compatibilities.mjs` y `verify-compatibilities-browser.mjs`). Navegador: `test:inventory-browser` (sección 12e a 1440 y 375, con «Se ve en la tienda», «sin confirmar», «Confirmar» y «Samsung A37»), `verify-ui-pilot.mjs --https-api --public-store` (búsqueda «a37» y «También sirve para» a 1440 y 375, y ahora también el carrito) y, sin cambios, units, sell-v2, warranty, store, store-offers, price-cut y sell.

**Desde I-9 (11/12/2026, rama `i-9`, sin migración):** `test:quick-create-postgres` (12 etapas) cambia la etapa de 51 filas por la de I-9: 100 variantes con códigos, stock y entradas en una operación (imprime `i9Timings`), repetición idempotente, 100 más a la misma referencia y 101 rechazadas en las dos rutas. `verify-inventory-quick-ui.mjs` añade las reglas de la lista y `test:inventory-browser` la lista a 1440 y 375 px (capturas `*-lista-variantes`, `375-lista-mas`, `*-atributo-repetido` y `*-agregar-5-a-*` con `INVENTORY_SCREENSHOTS`). `test:units-browser` elige «Combinar atributos»; `test:inventory-e2e` usa la lista sin nombres (una variante). En un clúster local desechable de PostgreSQL 17 pasan `test:quick-create-postgres`, `test:product-images-postgres`, `test:inventory-v2-api-postgres`, `test:public-store-postgres`, `test:store-inventory-postgres`, `test:store-visibility-postgres`, `test:inventory-units-postgres`, `test:services-postgres`, `test:offers-postgres`, `test:s-2-receipts-postgres` y `test:inventory-e2e` (23 etapas). También `npm test` de la API (430), `npm test`, `lint` y `build` del panel, y `test:inventory-browser`, `test:units-browser`, `test:store-browser`, `test:store-offers-browser`, `test:sell-v2-browser`, `test:warranty-browser` y `test:price-cut-browser`.

**Desde P-1 (15/12/2026, rama `p-1`, sin migración):** nueva `test:light-photos-browser` (8, con la API compilada y la URL local por la entrada estándar). `npm.cmd test` del panel incluye `verify-photo-compress.mjs`. Medición de bytes por pantalla: `node scripts/measure-light-photos.mjs heavy|light <salida.json>`.

**Desde P-2 (15/12/2026, rama `p-2`, sin migración):** nuevas `test:migrate-photos-postgres` (9 comprobaciones: ensayo, corte y reanudación, segunda pasada, `--delete-source` antes y después de verificar, huérfanos, cola y cierre de cuenta con los dos proveedores; usa el `sharp` de `catalog-generator/node_modules`) y `test:r2-photos-browser` (5, como `test:light-photos-browser`). R2 y Supabase se simulan en este equipo; ninguna prueba se conecta a ellos.

**Desde I-11 (15/12/2026, rama `i-11`, sin migración):** nuevas `test:inventory-import-postgres` (12 etapas con la app completa, dos cuentas y tiempos con 2.000 filas) y `test:inventory-import-browser` (1440 y 375 px; `IMPORT_SCREENSHOTS=<carpeta>` guarda capturas). `npm.cmd test` del panel incluye `verify-inventory-import.mjs` (lector, archivos maliciosos y límite del proxy) en lugar de las tres pruebas de la hoja. `test:inventory-e2e` importa archivos reales.

**Desde F4-1 (15/12/2026, rama `f4-1`, migración `20261215100000_service_orders`, sin aplicar):** nueva `test:f4-1-migration-postgres` (35 comprobaciones): consulta previa del runbook antes y después; bajada del precio aprobado con su evento; garantía sin presupuesto y con total 0; transiciones por tipo de orden, cada estado contra todos los demás; montos, aprobación e identidad; historial inmutable; numeración con 12 altas a la vez; propiedad entre cuentas; garantías; fotos (8 como máximo con 12 subidas a la vez); repuestos con sus movimientos; contraseña solo cifrada; y privacidad por tabla, al cerrar la cuenta y al anonimizar. `test:s-3-migration-postgres` siembra también órdenes de servicio. `service-secret.test.ts` cubre el cifrado y `test:cartera-browser` el bloqueo y el aviso de garantía de la ficha. Pasan 42 de las 43 suites `test:*-postgres` (16/12/2026); falla `test:scheduled-postgres`, igual que en `main` (T-3). **El clúster de pruebas debe responder en inglés** (`lc_messages = 'C'`): con Windows en español, `test:c-2-migration-postgres`, `test:c-8b-migration-postgres` y `test:i-8a-migration-postgres` fallan porque comparan el texto del error.

**Desde S-3 (10/12/2026, rama `s-3`, migración `20261211100000_privacy_cleanup`; publicada en `main` `0cf14df` el 11/12/2026):** nueva `test:s-3-migration-postgres` (49 comprobaciones): consulta previa del [runbook](despliegue-s-3.md) antes y después; cada trigger recreado acepta, solo con el ámbito de privacidad válido, el cambio de sus columnas personales a su valor anónimo o el borrado de recibos, y sigue rechazando todo lo demás; cierre de una cuenta nueva y de otra cerrada «antes de S-3» por el trabajo de cierre, por lotes: 0 recibos, ningún dato marcado en ninguna tabla, cifras idénticas, lote cortado sin restos, idempotente y otra cuenta intacta; «Anonimizar cliente»: palabra escrita, bloqueo por saldo y por documentos abiertos, 404 a otro dueño, idempotente, registro sin datos personales, otros clientes intactos una venta nueva crea otro cliente, y se conservan el IMEI y los textos propios del vendedor; el cierre borra también los textos propios (descripciones de gastos, motivos, notas de compatibilidades) y, con dos equipos que ya llevan los códigos anónimos de otro (ranura 1 y ranura 2), el IMEI salta al siguiente código libre y termina sin repetir ninguno. Nuevo `rehearse:previous-api` (`scripts/rehearse-previous-api.mjs`): ejecuta las suites `*-postgres` de un commit anterior, con su propio código y su cliente de Prisma, sobre las migraciones de la rama; con `main` (`5feee74`) y S-3 pasan 37 de 39 (fallan `test:scheduled-postgres`, T-3, y el `test:c-8b-migration-postgres` de `main`, que exige ser la última migración). `test:c-8b-migration-postgres` ya no exige ser la última migración: aplica las posteriores antes de comprobar la deriva. En un clúster local desechable de PostgreSQL 17 pasan 39 de las 40 suites `*-postgres`; falla solo `test:scheduled-postgres` (`FIGURES_SUMMARY`), anotada en T-3. `test:inventory-v2-schema-postgres` (intermitente, T-3) pasó. Pasan `npm test` de la API (430) y `tsc`; en el panel, `npm test`, `lint`, `build`, las 21 suites de navegador (`test:cartera-browser` con el botón «Anonimizar cliente» con y sin saldo, la confirmación y una API anterior), `verify-order-privacy-browser.mjs` (el aviso de la pantalla de cierre) y `test:inventory-e2e` (23 etapas).

**Desde S-2 (10/12/2026, rama `s-2`, sin migración):** nueva `test:s-2-receipts-postgres` (19 comprobaciones): guardia por módulo (ningún recibo nuevo de Ventas, pagos, abonos, Garantías o Gastos contiene nombre, teléfono, correo, dirección, notas, motivos, notas de pago, referencias, IMEI, serial, proveedor ni descripción), idempotencia campo a campo de 36 operaciones, compatibilidad con recibos del formato anterior en cada módulo (con Inventario: recibir equipos, acción por equipo con reemplazo y conversión a equipos) y el log de un error de validación real de Prisma. Nueva `src/utils/safe-log.test.ts` en `npm test` de la API (430). En un clúster local desechable de PostgreSQL 17 pasan 38 de las 39 suites `*-postgres`; falla solo `test:scheduled-postgres` (`FIGURES_SUMMARY`), anotada en T-3. `test:inventory-v2-schema-postgres`, también anotada en T-3, pasó en esta ejecución: queda como intermitente. Pasan además `npm test`, `lint` y `build` del frontend, las 21 suites de navegador del panel, `verify-order-privacy-browser.mjs` y `test:inventory-e2e` (23 etapas).

**Desde I-8c (10/12/2026, rama `i-8c`, sin migración):** pasan `test:quick-create-postgres` (12 etapas, con la nueva del costo obligatorio), `test:product-images-postgres` (11, con la nueva del límite de 8 fotos por variante y el texto alternativo de la tienda) y `test:public-store-postgres`, en un clúster local desechable de PostgreSQL 17. También `npm test` de la API (427), `npm test`, `lint` y `build` del frontend, `test:inventory-browser` y `test:units-browser`. Las dos suites que fallan en `main` y el carrito de `verify-ui-pilot.mjs --public-store` están anotados en T-3 ([estado](estado.md)).

**Desde I-8a (10/12/2026, rama `i-8a`):** 37 suites `test:*-postgres`. Se ejecutaron todas en un clúster local de PostgreSQL 17 (`initdb --locale=C`): pasan 35. Fallan `test:scheduled-postgres` (etapa `FIGURES_SUMMARY`, `setup.hasPublishedCatalog`) y `test:inventory-v2-schema-postgres` (etapa `SEARCH_KEY`, «Ñ without accent», probablemente por el `--locale=C` del clúster), **igual en `main` (`299b33e`)**: no los causa I-8a y quedan sin investigar.
- **Nueva `test:i-8a-migration-postgres`:** ensayo de la migración con la consulta previa del runbook antes y después (2.001 referencias, 1.501 con foto principal). Comprueba la copia con el mismo archivo y que ventas, existencias, precios y fotos de variante no cambian. También que la base rechaza una segunda principal, una novena foto, la posición 8, otra cuenta y el mismo archivo dos veces. Por último, que la consulta 3b detecta una foto principal cambiada por la API anterior después de migrar.
- **Nueva `test:product-images-postgres` (10 etapas):** las rutas de 9.12 contra PostgreSQL con un Storage simulado. Cubre:
  - subir, con el archivo bajo la referencia;
  - idempotencia: la repetición borra el archivo nuevo;
  - límite de 8 en la API y en la base;
  - ordenar y elegir la principal;
  - borrar con impacto y la cola de limpieza;
  - «Usar para todas» sin tocar Storage;
  - archivo compartido;
  - 404 para otra cuenta;
  - fotos por variante en la tienda;
  - huérfanos.
- **Adaptadas:** `store-inventory`, `store-visibility`, `public-store` y `platform-metrics` crean fotos generales en lugar de escribir `primaryImageId`. `store-inventory` admite 11 consultas por página: una más, fija, para las fotos generales.
- **Frontend:**
  - `verify-inventory-v2-ui.mjs`: la foto de la tarjeta, también con una API anterior; el texto del impacto; los errores nuevos en español.
  - `test:inventory-browser`: las dos secciones de fotos a 1440 y 375 px, con ordenar, principal, subir, quitar con aviso y «Usar para todas».
  - `test:sell-v2-browser`: la foto propia de la variante en el ticket.
  - `verify-ui-pilot.mjs --public-store`: la foto principal cambia con la variante. Esta suite no se podía ejecutar porque pasaba una `fill` sin definir; ya está definida. Ahora pasa la ficha y se agota después, en el carrito (`LOCAL_BROWSER_TIMEOUT`): es un problema anterior y queda sin investigar. En I-10 pasó completa, carrito incluido, con el panel compilado con `NEXT_PUBLIC_CATALOG_API_URL=https://127.0.0.1:4317/api`; falta confirmarlo en T-3.

**Desde I-8b (09/12/2026, rama `i-8b`):** 35 suites `test:*-postgres`. Se ejecutaron y pasan la nueva y las 16 de inventario, ventas y tienda: `quick-create`, `inventory`, `inventory-v2-api`, `inventory-v2-schema`, `inventory-damaged`, `inventory-units`, `services`, `price-cut`, `offers`, `store-inventory`, `public-store`, `owner-store`, `store-visibility`, `sales`, `sale-payments-api` y `account-lock`.
- **Nueva `test:quick-create-postgres` (11 etapas):** crea 1, 12 y 50 variantes y rechaza 51. Comprueba el movimiento «Alta inicial» y su libro, los SKU y códigos repetidos o ya usados, la idempotencia y que no quede nada si falla una fila (con un trigger temporal). También: `UNIT` y `SERVICE` sin stock, agregar variantes (404 para otra cuenta), la edición masiva con versiones nuevas, la aparición en la tienda con la foto de la referencia y las sugerencias de SKU.
- **Frontend:** `scripts/verify-inventory-quick-ui.mjs` entra en `npm test`. `test:inventory-browser` cubre a 1440 y 375 px el formulario nuevo: variantes rápidas, la pregunta del valor común, editar y quitar filas, el resumen, guardar, «Agregar variantes» y la edición de costo y mínimo. `test:units-browser` y `test:inventory-e2e` usan el formulario nuevo; el E2E prueba la sugerencia de SKU contra la API real.

**Desde C-8b, despliegue 1 (09/12/2026, rama `c-8b-1`):** 34 suites `test:*-postgres`, todas pasan ([runbook](despliegue-c-8b.md)).
- **Nueva `test:c-8b-code-postgres`:** recorre los flujos con las tablas antiguas presentes, comprueba que están vacías, las borra como lo hará el despliegue 2 y repite los flujos. Los flujos son: tienda pública, pedido, cotización, cliente del pedido, conversión a venta, anonimizar y borrar pedidos, catálogo y banners, borrado definitivo, cola de archivos, huérfanos, `/admin`, Inicio y cierre de cuenta. Control negativo: si la conversión vuelve a leer la línea con todas sus columnas, falla sin las tablas.
- **`test:dashboard-postgres`:** añade la etapa `STORE_STEP_IS_THE_RULE_OF_CATALOGO`. Compara «Publica tu tienda» con los conteos de Catálogo en cada estado: sin referencias, sin precio o foto, precio 0, oculta, categoría oculta y visible, y tienda archivada.
- **`test:catalog-deletion-postgres`:** sin tablas antiguas. `CIERRE_CON_PUBLICACION` pasa a `CIERRE_CON_INVENTARIO` y sale `RUTA_ANTERIOR_SIN_PEDIDOS_ENCOLA_SUS_ARCHIVOS` (la ruta `DELETE /catalogs/:id` se retira).
- **Otras suites sin rutas ni filas antiguas:**
  - `test:catalog-theme-postgres` ya no llama a `POST /catalogs` (sale `incompatibleCreateStatus`), y `test:c-2-migration-postgres` ya no usa su controlador (la tienda única la prueba `test:owner-store-postgres`).
  - `test:owner-store-postgres` crea la segunda tienda con Prisma.
  - `test:store-inventory-postgres` ya no lee `order_items.productId`.
  - `test:catalog-highlights-postgres` y `test:inventory-postgres` comprueban con SQL la fila antigua de su época y la borran antes de las migraciones siguientes.
  - Las suites de ventas, pagos y bloqueo usan líneas con variante.
- **`test:c-2-migration-postgres` y el idioma:** compara el texto en inglés del error de PostgreSQL. En un clúster en español, poner `ALTER DATABASE … SET lc_messages = 'C'`.

En `npm.cmd test` de la API (417 pruebas):
- **Nuevas:** `legacy-catalog-models.test.ts` (2 pruebas). Falla si un archivo vuelve a usar los modelos antiguos (delegados, dobles, tipos, importaciones, SQL o líneas con `productId`), y prueba cada regla con ejemplos prohibidos y permitidos.
- **`app.test.ts`:** suma las 8 rutas de catálogos retiradas a la lista de 404 y comprueba que siguen las vigentes.
- **Borrada:** «the previous route still refuses a catalog with orders and now queues its files».
- **Adaptadas:** el borrado de catálogo (doble estricto sin delegados antiguos), el cierre de cuenta, la cola de archivos («logos, banners and inventory photos»), la conversión (comprueba las columnas del `select`), el informe de huérfanos (4 fuentes) y el tema («on create/update» pasa a solo actualizar).

**Desde C-8 (09/12/2026, rama `c-8`):** siguen las 33 suites `test:*-postgres` y pasan todas. Cambian:
- `test:store-visibility-postgres` ya no falla de vez en cuando. **Causa:** los SKU de la prueba eran aleatorios (`randomUUID`), y la búsqueda acepta cada palabra en cualquier parte de la clave, SKU incluido; un SKU con «000» traía otra referencia a «ref 000» (cerca de un 0,7 % por variante). No era un fallo de la búsqueda. Ahora los SKU son solo letras, la búsqueda se repite 25 veces y un caso pone «000» en un SKU a propósito y comprueba que la otra referencia aparece. Pasó 6 de 6 seguidas.
- `test:platform-metrics-postgres` añade la etapa `PUBLISHED_STORES_READ_THE_INVENTORY`: tiendas publicadas y referencias visibles de `/admin` frente a la regla de la tienda, con cada motivo de exclusión, un catálogo archivado, uno inactivo y uno con solo productos antiguos. La carga del `EXPLAIN` siembra referencias de Inventario en lugar de productos.
- Dejan el interruptor y el catálogo antiguo: `test:public-store-postgres` (quedan las fotos y el cierre de cuenta; ofertas, cotización y reseñas antiguas salen), `test:order-idempotency-postgres` y `test:offers-postgres` (pedidos por variante), `test:store-inventory-postgres` (la etapa del interruptor pasa a comprobar `STORE_UPDATED`), `test:catalog-highlights-postgres` (sin destacados ni destinos antiguos), `test:catalog-theme-postgres` (lee la tienda nueva; la comparación visual con la referencia anterior a 2A queda marcada `OLD_STORE_RETIRED`) y `test:business-profile-postgres` (sin el lector antiguo).

En `npm.cmd test` de la API (416 pruebas): `app.test.ts` comprueba que ninguna ruta retirada tiene manejador y que, sin sesión, responden el 404 genérico. `current-price.test.ts` existía desde C-3 pero no estaba en la lista; ahora se ejecuta.

**Pruebas borradas en C-8**, todas porque probaban código retirado:

| Prueba | Qué probaba |
|---|---|
| API `cart-quote.test.ts` | La cotización firmada de productos del catálogo (`quoteToken`, `QUOTE_CHANGED`) |
| API `order-calculation.test.ts` | El total de un pedido con precios de `products` |
| API `product-pricing.test.ts`, `public-product-price.test.ts` | La oferta antigua (`salePrice` y fechas) y el precio público de un producto publicado. La disponibilidad pública sigue en `public-store.test.ts` |
| API `product-bulk.test.ts`, `product-import.test.ts`, `product-photo.test.ts` | Edición masiva, importación Excel y fotos de productos del catálogo |
| API `routes/product-import.routes.test.ts`, `routes/product-list.routes.test.ts` | Las rutas de importar y listar productos |
| API `schemas/product-review.test.ts`, `schemas/product-review.schema.test.ts` | Las reseñas |
| API `schemas/inventory-publication.schema.test.ts`, `services/inventory-publication.test.ts` | «Publicar en catálogo». Las fotos de variantes siguen en `inventory-publication-image.test.ts` |
| API `repositories/catalog-write-lock.test.ts` | Que crear o editar productos y categorías del catálogo tomaba el bloqueo del catálogo |
| Partes de `catalog-highlights.test.ts` | Destacados de productos del catálogo y el lector público antiguo. Los banners siguen |
| Partes de `order-quotation.test.ts`, `order-privacy.test.ts`, `public-order-resilience.test.ts` | Pedidos con productos del catálogo; pasan a variantes. Lo que no tenía otra prueba (versión del consentimiento, sin cotización en la transacción) se movió a `public-store.test.ts` |
| Partes de `product-image-cleanup.test.ts` | Encolar fotos al borrar productos; el trabajador de la cola sigue probado |
| Partes de `catalog-theme.test.ts`, `public-store.test.ts` | El lector público antiguo y el interruptor |
| Frontend `verify-product-import-flow.mjs` (`test:import-flow`), `verify-product-photos.mjs` | El flujo de importación y la subida de fotos de productos |
| Frontend, partes de `verify-product-import.mjs` | La plantilla, el lector de productos y el límite del proxy para importar. Las defensas ZIP y XML siguen en `verify-xlsx-defenses.mjs` |

**Desde C-7b (09/12/2026, rama `c-7b`):** son 33 suites `test:*-postgres`, con la nueva `test:c-7b-migration-postgres` (10 etapas: recibos de la tienda como los escribieron C-1b, C-6 y C-7, la consulta previa antes y después, intento fallido con un recibo que no se puede limpiar, recibos movidos sin datos personales, Inventario y Garantías idénticos, `compatibility_operations` sigue protegida, `store_operations` rechaza `UPDATE`, el código nuevo responde los recibos movidos y el borrado en una cuenta cerrada). Necesita `lc_messages = C`, como la de C-2. `test:catalog-deletion-postgres` comprueba además que el cierre de cuenta no deja recibos de la tienda. En `npm.cmd test`, `store-operations.test.ts` repite cada operación de la tienda y de «Mi negocio» y falla si un recibo guarda un campo de la ficha. `test:store-visibility-postgres` falló una vez de cuatro en la comparación de la búsqueda «ref 000» (devolvió también «Ref 106»); es intermitente y está en código que C-7b no toca.

**Desde C-7 (08/12/2026):** son 32 suites `test:*-postgres`, con la nueva `test:business-profile-postgres` (7 etapas: propuesta sin ficha, primer guardado y versiones, todos los lectores con ficha y sin ella, cotización ya emitida, página anterior, logo, asistente y publicación, y aislamiento entre cuentas). El cierre de cuenta y los huérfanos se prueban en `test:public-store-postgres` y `test:catalog-deletion-postgres`.

**Desde C-6 (08/12/2026):** eran 31 suites `test:*-postgres`, con la nueva `test:owner-store-postgres` (6 etapas: crear, publicar, destacados, categorías, banners con destino oculto, búsqueda por etiqueta y aislamiento entre cuentas). `test:catalog-highlights-postgres` fijaba `STORE_SOURCE=legacy` (hasta C-8).

**Desde C-5 (08/12/2026):** son 30 suites `test:*-postgres`, con la nueva `test:store-visibility-postgres` (5 etapas: mostrar y ocultar, lote con una referencia ajena, reintentos, motivos, y los filtros de la lista comparados con el módulo y con la tienda pública en 432 combinaciones). `test:c-2-migration-postgres` necesita un PostgreSQL con mensajes en inglés (`lc_messages = C`).

**Desde C-4 (07/12/2026):** son 29 suites `test:*-postgres`, con la nueva `test:store-inventory-postgres` (8 etapas: elegibilidad, lista blanca, ofertas, un pedido de principio a fin hasta la venta y la lista con 10 000 variantes). Las suites del código anterior de la tienda fijan `STORE_SOURCE=legacy`.

**Desde C-3 (07/12/2026):** son 28 suites `test:*-postgres`, con la nueva `test:offers-postgres`. `makeSaleService(db, today)` recibe el día de Bogotá de los precios: los ensayos lo adelantan para vencer una oferta sin tocar sus fechas, que subirían la versión.

**Desde C-2 (07/12/2026):** son 27 suites `test:*-postgres`, con la nueva `test:c-2-migration-postgres`, y pasan todas. Cada cuenta tiene un solo catálogo: `test:catalog-deletion-postgres` y `test:order-idempotency-postgres` crean una cuenta por catálogo. `test:sales-postgres` escribe con SQL los precios de su esquema intermedio (el cliente nombra las columnas de la oferta). Los importes de los pedidos llegan como texto.

**Desde C-1b (07/12/2026, rama `c-1b`):** son 26 suites `test:*-postgres`, con la nueva `test:catalog-deletion-postgres`, y pasan todas.

**Desde C-1 (07/12/2026, rama `c-1`):** son 25 suites `test:*-postgres`, con la nueva `test:public-store-postgres`, y pasan todas.

**Desde T-2 (07/12/2026, rama `t-2`):** pasan las 24 suites `test:*-postgres`, incluidas las cinco que fallaban en `main`:

| Suite | Fallo anterior | Causa y arreglo |
|---|---|---|
| `test:catalog-theme-postgres` | `LOCAL_DATABASE_IDENTITY` | Exigía exactamente 18 migraciones y escribía con el cliente de Prisma actual en un esquema antiguo. Busca su migración por nombre, crea los datos previos con SQL y aplica después las posteriores. |
| `test:catalog-highlights-postgres` | `ISOLATED_SCHEMA` | Exigía exactamente 19 migraciones. Mismo arreglo. |
| `test:platform-metrics-postgres` | `CONFIRMATION_DATABASE_CLOCK` | Ejecutaba el código actual sobre un esquema de 16 migraciones. Aplica las posteriores antes de usarlo. |
| `test:inventory-workbook-http-postgres` | Retirada en I-11 | La API `/inventory/workbook` ya no existe. Que responde 404 lo comprueba `test:inventory-import-postgres`. |
| `test:order-idempotency-postgres` | Fallo al cargar `session-version` | Importaba la aplicación antes de fijar la URL y no enviaba `quoteToken`. Crea su esquema y pide antes la cotización. |

`test:catalog-theme-postgres` omite **solo** la comparación visual contra el navegador si falta `%TEMP%/catalog-theme-baseline.json` (`visualEvidence.skipped = HISTORICAL_BASELINE_MISSING`): esa referencia se grabó antes de las paletas y ya no existe ([detalle](../catalog-api/docs/catalog-theme-migration-rehearsal.md)).

## Comandos y alcance

| Paquete / comando | Prerrequisitos | Qué verifica / persistencia |
|---|---|---|
| API: `npm.cmd test` | Dependencias y cliente Prisma generado. Sin `.env` ni base (sección anterior). | Suite declarada por [test.cjs](../catalog-api/scripts/test.cjs): esquemas, servicios, repositorios, HTTP loopback, autorización, PDF y límites. Usa dobles estrictos de persistencia/transacciones; no certifica PostgreSQL real ni Storage remoto. |
| API: `npm.cmd run build` | Cliente Prisma generado (`npm.cmd run prisma:generate`). | TypeScript mediante `tsc`; no ejecuta compras ni migraciones. |
| Frontend: `npm.cmd run lint` | Dependencias instaladas. | ESLint; no verifica interacción o persistencia. |
| Frontend: `npm.cmd run build` | Configuración local válida. | Compilación Next y TypeScript; no acredita conectividad de producción. |
| Frontend: `npm.cmd test` | Dependencias instaladas. | Empieza por [las defensas ZIP y XML](../catalog-generator/scripts/verify-xlsx-defenses.mjs) que usa Importar / Exportar Excel (antes `verify-product-import.mjs`) y termina con [las rutas retiradas](../catalog-generator/scripts/verify-retired-routes.mjs) (C-8): redirección del panel, ninguna llamada a la API retirada y `/admin` con la API anterior y la nueva. El proxy real (Origin antes de leer, límites) está en `verify-inventory-sheet.mjs`. Sin PostgreSQL. |
| Frontend: `node scripts/verify-public-seo.mjs` | Build específico y puertos 4317/4318 libres; seguir [preparación SEO](../catalog-generator/docs/public-seo.md#verificación-local-sin-producción). | [SEO](../catalog-generator/scripts/verify-public-seo.mjs): peticiones HTTP y HTML sin ejecutar JS de navegador; API loopback simulada, metadata, ausencia, timeout y fallback OG. No prueba tarjetas de WhatsApp reales. |
| API: `npm.cmd run test:offers-postgres` | Como los demás ensayos PostgreSQL (sección anterior). | [Ofertas y precio vigente](../catalog-api/src/scripts/verify-offers-postgres.ts): poner, cambiar y quitar la oferta por HTTP, idempotencia, versión vieja, cuenta ajena, lecturas, venta completa con oferta, `PRICE_CHANGED` al vencer o empezar, pausa y reanudación, el trigger, y un pedido con oferta convertido en venta. |
| API: `npm.cmd run test:c-7b-migration-postgres` | Como los demás ensayos PostgreSQL, con `lc_messages = C`. | [Migración de C-7b](../catalog-api/src/scripts/verify-c-7b-migration-postgres.ts): consulta previa antes y después, intento fallido con un recibo que no se puede limpiar, recibos de la tienda movidos sin datos personales, Inventario y Garantías idénticos, las dos tablas protegidas y el código nuevo sobre los recibos movidos. |
| API: `npm.cmd run test:c-2-migration-postgres` | Como los demás ensayos PostgreSQL (sección anterior). | [Migración de C-2](../catalog-api/src/scripts/verify-c-2-migration-postgres.ts): consulta previa antes y después, intento fallido con dos catálogos de un dueño, filas anteriores idénticas, referencias ocultas, cada regla con sus casos inválidos, importes `bigint` y los `INSERT` de la API publicada. |
| API: `npm.cmd run test:catalog-deletion-postgres` | Como los demás ensayos PostgreSQL (sección anterior). | [Integración](../catalog-api/src/scripts/verify-catalog-deletion-postgres.ts) de C-1b: borrado completo con otros catálogos y clientes intactos, dos solicitudes a la vez, bloqueo por venta, fallo a mitad, cola de archivos, huérfanos con un doble de Storage y cierre de cuenta con una publicación. |
| Frontend: `npm.cmd run test:catalog-deletion-browser` | Build del panel; puertos 4338/4339 libres. | [Navegador](../catalog-generator/scripts/verify-catalog-deletion-browser.mjs) contra una API simulada: diálogo de borrado, reintento, bloqueo por ventas e imágenes sin uso. |
| API: `npm.cmd run test:public-store-postgres` | Como los demás ensayos PostgreSQL (sección anterior). | [Integración](../catalog-api/src/scripts/verify-public-store-postgres.ts) de C-1 (19 comprobaciones): API HTTP real, PostgreSQL y un doble de Storage en loopback. Ofertas que no rebajan, fotos que faltan, disponibilidad, cotización sin esperas, reseñas de catálogos archivados, borrado de fotos y cierre de cuenta. Con el código anterior a C-1 fallan 16. |
| API: `npm.cmd run test:order-idempotency-postgres` | Como los demás ensayos PostgreSQL (sección anterior). | [Integración](../catalog-api/src/scripts/verify-order-idempotency-postgres.ts): API HTTP local y Prisma/PostgreSQL reales en un esquema propio; pedido con cotización, 409 sin ella, reintentos y concurrencia. |
| Frontend: `npm.cmd run test:inventory-e2e` | `npm.cmd run build` en `catalog-api`, `ALLOW_LOCAL_DB_TESTS=1` y la URL de `catalogo_test` por la entrada estándar; puertos 4358/4359 libres. | [E2E](../catalog-generator/scripts/verify-inventory-e2e.mjs): PostgreSQL, API, Next y navegador reales sobre la pantalla de Inventario v2; 23 etapas. |

El [documento de pruebas de API](../catalog-api/docs/testing.md) conserva el workaround de Windows para `os.userInfo`. Un sandbox puede impedir CDP en Chromium; distinguir ese fallo de infraestructura de una aserción del producto antes de declarar un resultado.

## Pruebas de navegador

Se ejecutan **de una en una** (comparten puertos) y sobre el `.next` ya construido, con API simulada en loopback. Necesitan Chrome o Edge y el OpenSSL de Git for Windows.

| Grupo | Build previo | Comandos (desde `catalog-generator`) | Estado 08/12/2026 |
|---|---|---|---|
| Panel | `npm.cmd run build` | `test:inventory-browser`, `test:units-browser`, `test:warranty-browser`, `test:model-compatibility-browser` (I-10c), `test:customer-sales-browser`, `test:sales-browser`, `test:sell-browser`, `test:sell-v2-browser`, `test:price-cut-browser`, `test:store-offers-browser` (C-5), `test:store-browser` (C-6), `test:business-browser` (C-7), `test:sale-detail-browser`, `test:fiado-browser`, `test:cartera-browser`, `test:expenses-browser`, `test:login-browser`, `test:panel-browser`, `test:dashboard-browser`, `test:order-customers-browser`, `test:catalog-deletion-browser` | Pasan las 20 |
| Panel, sin script npm | Igual | `node scripts/verify-order-privacy-browser.mjs` | Pasan |
| Catálogo público y su editor | Con `$env:NEXT_PUBLIC_CATALOG_API_URL = 'http://127.0.0.1:4347/api'` | `node scripts/verify-public-cart-browser.mjs`, `verify-public-highlights-browser.mjs`, `verify-public-layouts-browser.mjs`, `verify-legal-browser.mjs`, `verify-logo-palette-browser.mjs`, `verify-catalog-highlights-browser.mjs` (y con `--layout-settings`); `verify-public-seo.mjs` con `$env:PUBLIC_SEO_API_PORT = '4347'` | Pasan |
| Interfaz común y apariencia | Con `$env:NEXT_PUBLIC_CATALOG_API_URL = 'https://127.0.0.1:4317/api'` | `node scripts/verify-ui-pilot.mjs --https-api`, solo o con `--palette-settings`, `--public-cards`, `--public-themes`, `--public-store` | Pasan |

- `test:business-browser` recorre Ajustes → Mi negocio a 1440 y 375 px: propuesta, errores por campo, respuesta perdida, logo, conflicto de versión y API sin publicar. El resumen de Diseño y el asistente con y sin ficha están en `test:store-browser`. Usa la misma variable de capturas.
- `test:model-compatibility-browser` recorre «Compatibilidades por modelo» a 1440 y 375 px, con 11 y con 250 variantes, un corte y la reanudación, y «Quitar un modelo» (I-10d). Con `COMPAT_SCREENSHOTS=<carpeta fuera del repositorio>` guarda capturas.
- `test:store-browser` recorre el asistente, las cuatro pestañas, la vista previa, el borrador y el borrado a 1440 y 375 px. Con `STORE_SCREENSHOTS=<carpeta fuera del repositorio>` guarda capturas.
- **Retiradas en C-6**, porque su pantalla ya no existe: `test:import-browser`, `verify-product-bulk-browser.mjs`, `verify-product-offer-browser.mjs` y la opción `--panel` de `verify-ui-pilot.mjs`. `test:import-browser` también miraba el aviso «Verificación de correo» del panel, que se queda sin prueba de navegador.
- Borra la variable al terminar (`Remove-Item Env:NEXT_PUBLIC_CATALOG_API_URL`) y reconstruye: esos builds no se publican.
- `--public-store` (C-4) recorre la tienda del inventario: tarjetas y detalle en todas las plantillas y paletas, y el flujo de variante, carrito, pedido y WhatsApp a 375 y 1280 px. Los datos están simulados. `scripts/verify-public-store.mjs`, dentro de `npm.cmd test`, comprueba la lectura de las respuestas.
- `--public-variants` (C-9) recorre la ficha con 8 y con 67 variantes a 320, 375 y 1280 px, en las 7 plantillas con todas las paletas: buscar, ver todas, elegir, añadir al carrito, por compatibilidad, sin resultados con WhatsApp y solo con teclado. Mide el contraste de «Seguir explorando» y del botón principal, también con el puntero encima, y recorre la ficha en celulares de 568, 667 y 844 px de alto para comprobar que el botón de WhatsApp nunca tapa el selector (C-9b). Las únicas diferencias admitidas con la referencia son el color de esos dos textos (TECH y GRID sin paleta) y el botón de WhatsApp. Necesita `--variant-baseline scripts/visual-baselines/product-variants.json.gz` (estilos, cajas y píxeles de la ficha con 8 variantes, grabados antes de C-9); `--record-variant-baseline <archivo>` graba otra. Con `VARIANT_SCREENSHOTS=<carpeta fuera del repositorio>` guarda las capturas.
- **`--public-themes` falla desde C-8** (visto el 14/12/2026 en `main`, `7e3b13f`): al comparar la ficha espera el botón de reseñas, que C-8 retiró («Historical review action identified»). Pendiente para T-3.
- Para comparar con las referencias versionadas, descomprímelas y pásalas tal cual. Una grabada después de C-1 no sirve: la prueba repone la frase de existencias anterior a C-1.
- `--public-cards` y `--public-themes` comparan el antes y el después de un cambio. **Antes** de tocar el catálogo público, graba la referencia con `--record-card-baseline <archivo>` o `--record-theme-baseline <archivo>`; después, compara con `--card-baseline <archivo>` o `--theme-baseline <archivo>`. Sin referencia fallan a propósito. Las referencias vigentes, grabadas antes de C-1, están en [visual-baselines](../catalog-generator/scripts/visual-baselines/README.md). El 07/12/2026 se grabó y comparó el mismo código: acredita que las pruebas funcionan, no que el aspecto sea igual al de octubre.
- **Fallos intermitentes.** `BROWSER_CPU_THROTTLE=6` (procesador seis veces más lento) y `BROWSER_API_DELAY=300` (hasta 300 ms por respuesta) los reproducen en las pruebas que usan [private-panel-browser-fixture.mjs](../catalog-generator/scripts/private-panel-browser-fixture.mjs). Regla: después de una acción, esperar al valor (`waitFor`, `waitText`), no leerlo en el acto.

## Otros scripts disponibles

La API declara `dev`, `start`, `contracts:generate`, `prisma:generate`, `prisma:migrate`, `prisma:migrate:deploy` y `prisma:studio`; el frontend declara `dev` y `start`. Son herramientas de desarrollo/operación, no pruebas. `contracts:generate` modifica el contrato generado y no cubre aún todas las rutas/respuestas. Las migraciones y Studio pueden modificar datos: no ejecutarlos como comprobaciones inocuas.

No hay scripts independientes `typecheck` en ninguno de los paquetes; ambos builds incluyen TypeScript. La API no declara `lint`. No instalar herramientas para suplir estos scripts durante una verificación.

La validación de esquema, `migrate status`, reproducción de migraciones, `migrate diff`, inspección de las cinco CHECK y restauración se ejecutan por separado en base aislada con el [procedimiento de migraciones](migrations.md#cómo-verificar-antes-de-aplicar). Prisma diff no acredita las CHECK no representadas por PSL.

## Evidencia y límites

| Método | Evidencia disponible y límite |
|---|---|
| Suite habitual de API | 81 pruebas aprobadas en el bloque previo de mejoras del importador. Dobles y HTTP local; no reinterpretarlas como 81 pruebas de PostgreSQL. |
| PostgreSQL real de idempotencia | Ensayo histórico del 23 de octubre: diez migraciones y tres CHECK, concurrencia y restauración. La versión con cotizaciones pasa desde T-2 (07/12/2026) sobre PostgreSQL 17 local. Véase [historial](historial/2026-10-23-idempotencia.md). |
| PostgreSQL real del importador | Cierre comunicado de seis escenarios, incluidos concurrencia, edición manual y rollback por fila, antes del lector. No hay un script dedicado de ese ensayo en el repositorio; no inventar un comando reproducible ni afirmar su repetición en esta sesión. Véase [contrato](product-import.md). |
| Lector/flujo/navegador del importador | Último bloque: 17/22 grupos y verificador Chromium aprobados. Navegador contra API simulada; no acredita integración completa con PostgreSQL. |

Cada entrega debe registrar comando exacto, resultado, fecha, método y lo no verificado. Los resultados de bloques anteriores se conservan como [historial](historial/README.md), sin sustituir sus cifras.

## Verificación manual pendiente

- Excel de escritorio, Safari/Firefox, dispositivos físicos y tecnologías de asistencia; la prueba móvil automatizada no equivale a auditoría WCAG.
- Flujo completo de compra con API y PostgreSQL reales en entorno aislado, incluido pedido sin cotización y recuperación por idempotencia.
- Cachés/tarjetas de WhatsApp y conectividad real de imágenes, revisadas tras despliegue autorizado.
- Configuración efectiva de Render/Vercel, versión publicada, secretos y logs que pudieran contener query tokens: revisión operativa autorizada, sin imprimir valores sensibles.
- Retención/anonimización y limpieza Storage: son trabajo pendiente de producto/operación, no capacidades verificadas por estas suites.
