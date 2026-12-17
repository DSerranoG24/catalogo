# Despliegue de F4-6

F4-6 añade a Servicio técnico productos del inventario, el envío a un colega, las garantías, los recordatorios y los equipos abandonados. Diseño: [contrato, sección 22](service-contract.md#22-f4-6-productos-en-la-orden-colega-garantías-recordatorios-y-abandono).

| Rama | Migración | Estado |
| --- | --- | --- |
| `f4-6` | `20261218100000_service_products_colleague` | **Aplicada en producción** por el dueño con este runbook (22 objetos, 9 reglas, misma huella) y publicada en `main` (`d3f733c`, 17/12/2026) |

## Runbook

Preparado el 17 de diciembre de 2026 para que el responsable aplique en producción la migración de F4-6 y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261218100000_service_products_colleague` | Una transacción con `lock_timeout` de 5 s. Añade 9 columnas, un tipo con 2 valores, 2 valores a tipos que ya existen, 3 índices únicos, una llave foránea, un CHECK, 2 funciones y 2 triggers. Reemplaza 3 CHECK y 6 funciones. No cambia ni borra ninguna fila. |
| API (`f4-6`) | Productos en la orden, colega, garantías, recordatorios, abandono y «Pasar a inventario». Inicio cuenta los equipos sin recoger. |
| Panel (`f4-6`) | Las pantallas de todo lo anterior, «Enviar a servicio técnico» en los reclamos y la devolución de ventas con reparación y productos. |

**Columnas nuevas:**

| Columna | Para qué |
| --- | --- |
| `service_order_costs."billing"` | El producto va «Incluido» o «Cobrar». |
| `service_order_costs`: `"unitPrice"`, `"unitDiscount"`, `"discountReason"`, `"discountReasonCode"`, `"offerApplied"`, `"termsVersion"` | El precio acordado al agregar un producto que se cobra, su rebaja y el motivo. |
| `service_order_costs."colleagueNote"` | La nota del envío a un colega. |
| `"SaleLine"."serviceCostId"` | La línea de venta que cobra un producto de una orden. |

**Reglas que aplica la base:**

| Regla | Cómo queda |
| --- | --- |
| Qué se agrega | Solo productos por cantidad y vendibles: ni celulares con IMEI, ni repuestos, ni servicios. En una garantía, solo «Incluido». |
| Lo acordado no cambia | El precio, la rebaja y el costo de un producto agregado son inmutables. Una rebaja exige motivo. |
| Se cobra todo | Una orden no se puede entregar sin la línea de venta de cada producto por cobrar. |
| Una sola vez | Una garantía abierta por reparación, y un envío a un colega sin regreso por orden. |

**Requisito:** F4-5 (`20261217100000_service_charges`) aplicada (consulta 5) y `main` en `6025249` o posterior.

**Variables de Render:** ninguna nueva.

**Ensayos locales (17/12/2026, PostgreSQL 17 desechable):**

- `test:f4-6-migration-postgres`, 8 comprobaciones. Ejecuta la consulta previa de este runbook antes y después de migrar y comprueba las reglas de la base y la privacidad.
- `test:service-extras-postgres`, 10 comprobaciones por HTTP: productos, colega, garantías, recordatorios, abandono, inventario, privacidad y recibos.
- `test:s-3-migration-postgres` (49) y `test:f4-1-migration-postgres` (36), con los datos nuevos sembrados.
- `test:service-extras-browser`, 7 recorridos a 1440 y 375 px: productos, cancelar con productos, colega, garantía de una reparación, garantía de un producto vendido, recordatorios y abandono.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 6025249 <carpeta nueva>`): 44 de sus 48 suites pasan en la primera vuelta. `test:scheduled-postgres` ya fallaba antes (T-3). Las otras tres fallaron por el ensayo, no por la API, y pasan al corregirlo: `test:migrate-photos-postgres` necesita `catalog-generator` enlazado (usa su `sharp`); `test:c-2-migration-postgres` comparaba también la columna nueva y vacía `"SaleLine"."serviceCostId"`; y `test:f4-1-migration-postgres` abría varias garantías de la misma reparación, algo que la base ahora impide y que la API publicada no hace, porque no tiene cómo crear garantías.
- Todas las suites de la rama: 49 de las 50 de PostgreSQL pasan; falla solo `test:scheduled-postgres` (T-3). Pasan los 27 recorridos de navegador (`test:service-browser` falló en la primera vuelta por un error de la pantalla de cancelar, ya corregido, y pasa al repetirla), las 498 pruebas unitarias de la API, las del panel, `lint` (0 errores), los tipos y las dos compilaciones. La API no tiene scripts `lint` ni `typecheck`: se usó `npx tsc --noEmit`.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f4-6-preflight.sql`](sql/verify-f4-6-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** sus columnas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F4-6 o creó objetos a mano. **Detente** y avisa. |
| 2. Reglas que se reemplazan | 9 filas con `con_f4_6 = false`. | Menos de 9: alguien tocó el esquema a mano. **Detente** y avisa. |
| 3. Filas que se revisan | `garantias_repetidas` y `colegas_repetidos` en 0. Lo demás es informativo. | Otra cifra: los índices únicos no se pueden crear. **Detente** y avisa. |
| 4. Huella de cifras | Informativo: anótala. | — |
| 5. Registro de Prisma | F4-5 con `aplicada = true` y `revertida = false`; ninguna fila de F4-6. | Sin F4-5: detente. Con una fila de F4-6: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

**Elige un momento sin ventas.** La migración bloquea por un momento las líneas de venta y las tablas de Servicio técnico. Una venta que coincida espera unos instantes.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `f4-6` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261218100000_service_products_colleague`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 22 filas: 9 de columna, 4 de enum, 3 índices, 2 reglas, 2 funciones y 2 triggers. |
| 2 | 9 filas, todas con `con_f4_6 = true`. |
| 3 y 4 | Lo mismo que antes, si nadie trabajó entre medias. |
| 5 | F4-5 y F4-6 con `aplicada = true` y `revertida = false`. |
| 7 | 0 en las cuatro columnas. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da 9 con `false` y la 4 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261218100000_service_products_colleague
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f4-6` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f4-6` falla en Ventas, Inicio y Servicio técnico.

**Espera a que Render y Vercel terminen antes de usar lo nuevo.** El panel anterior no sabe mostrar un celular en el taller, y la API anterior no sabe leer los productos de una orden.

### 6. Comprobar el despliegue

Hazlo **antes de agregar el primer producto o enviar el primer reclamo**: después, volver atrás cuesta más (paso 7).

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **Panel, solo mirar:** Inicio, Inventario, Historial y Servicio técnico abren. Una orden abierta muestra «Agregar producto» y, en reparación, «Enviar a un colega». Una orden entregada muestra «Recibir por garantía».
4. **SQL Editor** (solo lectura): consulta 4, la misma huella si no hubo actividad; consulta 7, 0 en las cuatro columnas.

Si hay órdenes listas desde hace más de 15 días, aparecen de inmediato en «Listos sin recoger». Es lo esperado: no se envía nada solo.

### 7. Volver atrás

- **Solo el código:** `6025249` funciona con la migración aplicada, **mientras nadie haya usado lo nuevo**. Esa versión falla al leer un producto de una orden o un celular en el taller, y no tiene cómo registrar el regreso de un colega. Comprueba antes que esta consulta da 0 en las tres columnas:

  ```sql
  SELECT (SELECT count(*) FROM service_order_costs WHERE kind::text = 'PRODUCT') AS productos,
         (SELECT count(*) FROM inventory_units WHERE status::text = 'IN_SERVICE') AS equipos_en_taller,
         (SELECT count(*) FROM service_orders WHERE status = 'AT_COLLEAGUE' OR (type = 'WARRANTY' AND status NOT IN ('DELIVERED', 'ABANDONED', 'CANCELLED'))) AS colega_o_garantia_abiertas;
  ```

  Si alguna no da 0, no vuelvas atrás: se corrige con una versión nueva.
- **La migración:** no hace falta revertirla. Si hubiera que quitarla, se necesita una migración nueva. No se borra a mano.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior (`6025249`) | Funciona igual que antes (ensayado). |
| API nueva sin la migración | **No debe pasar:** fallan Ventas, Inicio y Servicio técnico. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. No ofrece nada de F4-6. Solo falla la lista de equipos de un producto si uno ya está en el taller, y eso exige haber usado el panel nuevo. |
| Panel nuevo + API anterior | Funciona. No ofrece las acciones de F4-6, porque la respuesta no trae sus datos. |
