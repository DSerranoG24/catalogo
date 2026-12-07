# Runbook: Inventario v2 I-1, esquema base (`20261201100000_inventory_v2_base`)

Preparado el 1 de diciembre de 2026 para que el responsable aplique en producción la migración de I-1 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2), el volcado manual (2.1 a 2.6) y la cuenta de prueba (7.0). Sigue la estructura del [runbook de F2-1](despliegue-f2-1.md). Complementa [migraciones](migrations.md) y el [contrato de Inventario v2](inventory-v2-contract.md).

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261201100000_inventory_v2_base` | **Aditiva**, en una transacción con `lock_timeout` de 5 s. Crea 3 tipos (`InventoryProductKind`, `InventoryProductStatus`, `InventoryItemCondition`); 2 tablas (`inventory_products`, `inventory_categories`, esta vacía); 11 columnas en `inventory_items` (`productId`, tres pares de atributo, `condition` con `NEW`, `barcode`, `warrantyDays` con 0, `searchKey`); FKs compuestas por dueño con `ON DELETE RESTRICT`; 3 CHECK; 9 índices; 8 funciones nuevas, `inventory_versions` sustituida, y 8 triggers (2 en `inventory_items`, 2 en `inventory_products` y uno en cada tabla de compatibilidades: `item_compatibilities`, `compatibility_sets`, `device_model_names`, `device_models`). **Única reescritura: el relleno.** Crea una referencia `QUANTITY` activa por artículo (mismo id y nombre) y rellena `productId` y `searchKey` de cada artículo; no cambia nombres, existencias, versiones ni `updatedAt`. Después `productId` pasa a obligatorio. |
| API (`catalog-api`) | Cliente de Prisma con los modelos nuevos; el ensayo nuevo `test:inventory-v2-schema-postgres`; cuatro ensayos anteriores crean sus datos previos con SQL (el cliente nuevo nombra las columnas nuevas). **Sin rutas nuevas ni cambios de comportamiento.** |
| Frontend (`catalog-generator`) | Sin cambios. |

**Ensayo de la migración (1/12/2026)** en un clúster PostgreSQL 17 local desechable: `test:inventory-v2-schema-postgres` aplica las 43 migraciones anteriores, escribe con SQL los artículos del diagnóstico de dos dueños y 10 000 artículos de un tercero, aplica I-1 con `prisma migrate deploy` sobre **10 005 artículos en 2,3 s** (proceso de Prisma incluido) y comprueba: sin deriva frente a `schema.prisma`, relleno 1:1, alta con la API publicada (sin `productId`), clave de búsqueda, código de barras único por dueño, CHECK y aislamiento entre cuentas. También pasaron sobre las 44 migraciones `test:inventory-postgres`, `test:inventory-batches-postgres`, `test:sales-postgres`, `test:sale-payments-postgres`, `test:sale-payments-api-postgres`, `test:account-lock-postgres`, `test:expenses-postgres`, `test:scheduled-postgres`, `test:receivables-schema-postgres`, `test:receivables-api-postgres`, `test:dashboard-postgres` y `test:dashboard-receivables-postgres`.

**Bloqueos:** `ALTER TABLE inventory_items` toma `ACCESS EXCLUSIVE` y el relleno actualiza cada artículo; `CREATE TRIGGER` sobre las cuatro tablas de compatibilidades y la FK hacia `"InventoryItemImage"` toman `SHARE ROW EXCLUSIVE`. Todo se mantiene hasta el `COMMIT` (en el ensayo, unos 2 s con 10 000 artículos; con el volumen actual, menos). Mientras tanto esperan las ventas, los movimientos de inventario, la publicación en el catálogo y las compatibilidades. Si otra transacción ocupa alguna de esas tablas más de 5 s, la migración falla sin cambios (paso 4). Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **El código publicado hoy (`4ac6ff2`) funciona con el esquema nuevo:** su cliente de Prisma no conoce las columnas nuevas; cuando crea un artículo sin `productId`, el trigger `inventory_item_v2_guard` le crea su referencia 1:1 y su clave (el ensayo lo comprueba con el repositorio actual: crear, reintentar, mover y listar). Cambiar el nombre de un artículo arrastra el de su referencia mientras sea la única variante sin atributos. Ningún código borra usuarios ni artículos, así que `RESTRICT` no cambia nada.
- **La API nueva necesita la migración:** su cliente nombra `productId`, `condition`, `searchKey`, etc. en cada lectura de `inventory_items`. Sin la migración fallarían Inventario, Vender y la publicación. Por eso la migración va antes del push.
- El frontend no cambia; Vercel puede reconstruir sin efecto.

## 0. Preparación (sin tocar producción)

```powershell
git status                          # limpio, en la rama que se va a publicar
git log --oneline -5
```

Verifica localmente la versión que se publicará. Las pruebas de la API no deben depender de `.env` (ver [estado](estado.md#pendientes-vigentes)): da valores de prueba solo a ese proceso.

```powershell
cd catalog-api;          npm.cmd ci; npm.cmd run build; npm.cmd test
cd ..\catalog-generator; npm.cmd ci; npm.cmd run lint; npm.cmd run build; npm.cmd test
```

Opcional, con un clúster local de prueba (nunca producción):

```powershell
cd catalog-api; npm.cmd run build
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:inventory-v2-schema-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, abre [`docs/sql/verify-inventory-v2-preflight.sql`](sql/verify-inventory-v2-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado (la 4b va comentada: es solo para después).

| Consulta | Esperado | Si no se cumple |
| --- | --- | --- |
| 1. Objetos que crea la migración | 0 filas. | Algún objeto ya existe y la migración fallaría completa: **no migres** y revisa de dónde viene. |
| 2. Columnas nuevas de `inventory_items` | 0 filas. | Igual que la 1. |
| 3. Registro de Prisma | Una fila: `20261130100000_receivables_portfolio` con `aplicada = true` y `revertida = false`. Ninguna fila de I-1. | Sin F2-1: **detente** y aplica antes el [runbook de F2-1](despliegue-f2-1.md). Con fila de I-1: alguien la aplicó o la intentó (paso 4). |
| 4. Artículos | `sin_nombre = 0`. Anota `articulos`. | Un artículo con nombre vacío haría fallar la migración sin cambios (la referencia exige nombre). **No migres**: avísalo para decidir el arreglo. |
| 5. Transacciones de más de un minuto | Idealmente 0 filas. | Espera a que terminen o elige otro momento. |

## 2. Respaldo: volcado manual obligatorio

El plan de Supabase es Free: no hay copias automáticas recuperables. Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama que se publicará activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261201100000_inventory_v2_base`. Si hay cualquier otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

`prisma:migrate:deploy` ejecuta `prisma migrate deploy`. Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite las consultas previas:
- **Consulta 1:** ahora **30 filas**: 2 `table`, 3 `type`, 8 `function`, 8 `trigger` y 9 `index`.
- **Consulta 2:** 11 filas.
- **Consulta 3:** las dos migraciones con `aplicada = true` y `revertida = false`.
- **Consulta 4:** las mismas cifras que antes.
- **Consulta 4b** (quita los `--`): `referencias`, `con_referencia` y `con_clave` iguales a `articulos`; `categorias = 0`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

La migración es una sola transacción (`BEGIN … COMMIT`): si falla, **no deja cambios parciales**, tampoco del relleno.

1. `migrate deploy` muestra `P3018`. Un nuevo intento mostraría `P3009`: no reintentes a ciegas.
2. Causas esperables:
   - `canceling statement due to lock timeout`: otra transacción ocupaba una tabla más de 5 s;
   - un objeto con el mismo nombre (consulta 1 o 2 con filas);
   - `inventory_products_valid_check`: un artículo con nombre vacío (consulta 4);
   - un permiso insuficiente del usuario de conexión.
3. Confirma que las consultas 1 y 2 vuelven a dar 0 filas: nada quedó creado.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261201100000_inventory_v2_base
   ```

5. Si fue el bloqueo, repite desde el paso 1 en un momento sin actividad. En cualquier otro caso, **no publiques el código** hasta resolver la causa. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien, con autorización, publica la rama en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar Render

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma, y `GET https://<API>/api/health` → 200.
2. **Vercel:** sin cambios de frontend. Si reconstruye, comprueba que el deployment quede *Ready*.

## 7. Prueba de humo, en la cuenta de prueba

En la **cuenta de prueba** (ventana privada, ver 7.0 del runbook de Ventas), nunca en la cuenta real. Usa el prefijo `HUMO`.

1. **Inventario.** El listado carga como antes. Crea «HUMO I-1» con SKU `HUMO-I1` y existencias 3; cámbiale el nombre a «HUMO I-1 b» y registra una entrada de 1.
2. **Búsqueda.** Busca `humo` y `HUMO-I1` en Inventario y en Vender: aparece.
3. **Venta.** En Vender, vende 1 unidad de ese artículo y entrégala: existencias 3.
4. **Catálogo.** Publica el artículo en el catálogo de prueba y ábrelo: se ve como antes.
5. **Compatibilidades** (si la cuenta las usa): añade una al artículo; funciona como antes.
6. **Base de datos** (SQL Editor, solo lectura; sustituye el SKU si usaste otro):

   ```sql
   SELECT p.name, p.kind, p.status, i."searchKey"
     FROM inventory_items i JOIN inventory_products p ON p.id = i."productId"
    WHERE i.sku = 'HUMO-I1';
   SELECT count(*) FROM inventory_categories;
   ```

   Esperado: una fila `HUMO I-1 b`, `QUANTITY`, `ACTIVE`, con una clave que contiene `|humoi1b|` y `|humoi1|`; y 0 categorías.

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior (Recuperación).

## 8. Cierre

- Anota en [estado](estado.md) la fecha, el SHA publicado, el registro del volcado, las cifras de la consulta 4/4b y el resultado de la prueba de humo.
- Los datos de humo quedan en la cuenta de prueba.
- Conserva el volcado hasta confirmar que producción funciona con normalidad y luego aplica tu política de borrado: contiene datos personales.

## Recuperación de aplicación

- Volver al código anterior (`4ac6ff2`) es compatible con el esquema nuevo: los triggers siguen creando la referencia y la clave de cada artículo nuevo, y las columnas nuevas quedan con sus valores por defecto. No hace falta revertir la migración.
- No borres tablas, columnas, tipos ni triggers por SQL para «volver atrás». Cualquier cambio posterior va en una migración nueva revisada.
- Restaurar el volcado sobre producción pierde todas las escrituras posteriores y es el último recurso, con decisión explícita (2.6 del runbook de Ventas).
