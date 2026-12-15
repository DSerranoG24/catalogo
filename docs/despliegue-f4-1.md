# Despliegue de F4-1

F4-1 crea en la base lo que necesita Servicio técnico y lo incluye desde el primer día en la limpieza del cierre de cuenta y en «Anonimizar cliente». No hay rutas ni pantallas de órdenes todavía. Diseño: [contrato de Servicio técnico](service-contract.md) y [diagnóstico F4-0](f4-diagnostico.md). Privacidad: [diagnóstico S-1, 11.6](s-1-diagnostico.md#116-servicio-técnico-f4-1).

| Rama | Migración | Estado |
| --- | --- | --- |
| `f4-1` sobre `f4-0` (`main` en `bc999bd`) | `20261215100000_service_orders` | **Sin aplicar y sin publicar** |

## Runbook

Preparado el 15 de diciembre de 2026 para que el responsable aplique en producción la migración de F4-1 y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261215100000_service_orders` | Una transacción con `lock_timeout` de 5 s. Añade 6 tablas vacías (`service_settings`, `service_orders`, `service_order_events`, `service_order_notes`, `service_order_photos`, `service_order_costs`), 5 enums, 14 funciones, 22 triggers y 3 columnas: `inventory_products."internalUse"` (`false` en todas las referencias) y `inventory_movements."serviceOrderId"` y `"serviceOrderCostId"` (nulas). Recrea 5 CHECK y 2 funciones: aceptan valores nuevos y conservan lo que ya aceptaban. No cambia ni borra ninguna fila. |
| API (`f4-1`) | El cierre de cuenta limpia también las tablas nuevas y la carpeta de fotos `<cuenta>/service`. «Anonimizar cliente» limpia sus órdenes, incluidos IMEI y serial de los equipos que trajo a reparar; se bloquea con órdenes sin terminar y avisa si una reparación sigue en garantía. El cifrado de la contraseña del equipo queda listo, sin que nada lo use todavía. |
| Panel (`f4-1`) | En la ficha del cliente, dos textos que solo aparecen si el cliente tiene órdenes de servicio. Hoy nadie las tiene: no se ve ningún cambio. |

**Requisito:** S-3 (`20261211100000_privacy_cleanup`) aplicada (consulta 5) y `main` en `bc999bd`.

**Variables de Render:** ninguna para F4-1. `SERVICE_SECRET_KEYS` hace falta desde F4-2 (sección 8).

**Ensayos locales (15/12/2026, PostgreSQL 17 desechable):**

- `test:f4-1-migration-postgres`, 33 comprobaciones. Ejecuta la consulta previa de este runbook antes y después de migrar, y comprueba estados, montos, historial, numeración, propiedad, garantías, fotos, repuestos, contraseña y privacidad.
- `test:s-3-migration-postgres`, 49 comprobaciones, ahora también con órdenes de servicio sembradas.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- bc999bd <carpeta nueva>`): ejecuta las 41 suites de `bc999bd`, con su código y su cliente de Prisma, sobre la base ya migrada. Pasan 37. Las otras 4:
  - `test:scheduled-postgres`: el fallo ya conocido de `main` (T-3).
  - `test:c-2-migration-postgres`: compara la huella de filas enteras y ve la columna nueva `internalUse`. En `f4-1` está corregida y pasa.
  - `test:s-3-migration-postgres`: la versión de `bc999bd` aparta solo S-3 y aplica F4-1 antes que su requisito, un orden que no se da en producción. En `f4-1` está corregida y pasa.
  - `test:platform-metrics-postgres`: falló una vez, sin que el ensayo guardara el motivo. Había pasado en la vuelta anterior y después pasó 4 veces seguidas con la API publicada y 4 con la de `f4-1`. Parece un fallo aislado; la causa no se conoce.
- Todas las suites de `f4-1`: pasan 41 de 42; falla `test:scheduled-postgres` (T-3). Detalle en [testing](testing.md).
- Panel: `lint`, `test`, `build` y `test:cartera-browser`.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f4-1-preflight.sql`](sql/verify-f4-1-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** sus tablas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F4-1 o creó objetos a mano. **Detente** y avisa. |
| 2. Reglas que se amplían | 7 filas con `con_f4_1 = false`. | Menos de 7: alguien tocó el esquema a mano. **Detente** y avisa. |
| 3. Filas que se vuelven a revisar | Informativo: anota las cifras. | — |
| 4. Huella de cifras | Informativo: anótala. | — |
| 5. Registro de Prisma | S-3 con `aplicada = true` y `revertida = false`; ninguna fila de F4-1. | Sin S-3: detente. Con una fila de F4-1: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Hazlo con poca actividad: mientras corre, las escrituras de inventario, ventas y garantías esperan.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `f4-1` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261215100000_service_orders`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 50 filas: 3 columnas, 5 enums, 14 funciones, 6 tablas y 22 triggers. |
| 2 | 7 filas, todas con `con_f4_1 = true`. |
| 3 y 4 | Lo mismo que antes, si nadie vendió, cobró ni movió inventario entre medias. |
| 5 | S-3 y F4-1 con `aplicada = true` y `revertida = false`. |
| 7 | Todo en 0, salvo `cuentas_cerradas`. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da 7 con `false` y la 4 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261215100000_service_orders
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f4-1` en `main` (avance rápido; lleva también los documentos de F4-0) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f4-1` falla al leer las referencias y los movimientos del inventario (columnas nuevas), al abrir «Anonimizar cliente» y en el trabajo de cierre. La API publicada (`bc999bd`) sí funciona con la migración aplicada (Ensayos locales).

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura): consulta 4, la misma huella si no hubo actividad; consulta 7, todo en 0 salvo `cuentas_cerradas`.
4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - Inventario abre y muestra las mismas referencias y existencias.
   - Crea una venta con un producto y confírmala: el stock baja.
   - En Cartera, la ficha de un cliente sin saldo muestra «Anonimizar cliente» como antes, sin textos nuevos.

### 7. Volver atrás

- **Solo el código:** publica en `main` el SHA anterior (`bc999bd`). Funciona con la migración aplicada. Es válido mientras no existan órdenes de servicio: la limpieza de privacidad de `bc999bd` no las conoce. Desde F4-2 ya no se podrá volver a `bc999bd` sin revisar esto.
- **La migración:** no hace falta revertirla; las tablas quedan vacías y sin uso. Si hubiera que quitarla, se necesita una migración nueva. No se borra a mano.

### 8. `SERVICE_SECRET_KEYS` (solo desde F4-2)

Cifra la contraseña, el PIN o el patrón que el cliente deja para probar su equipo. **En F4-1 no hay que crearla.** Se puede dejar creada antes; no tiene efecto hasta F4-2.

- **Formato:** `k1:<32 bytes en base64>`, secreta y solo en la API de Render. Nunca en Vercel, en el repositorio ni en un chat.
- **Generarla** en tu equipo:

  ```powershell
  node -e "console.log('k1:'+require('crypto').randomBytes(32).toString('base64'))"
  ```

- **Copia:** guárdala en tu gestor de contraseñas. Si se pierde, las contraseñas de las órdenes abiertas no se pueden leer y hay que pedírselas otra vez al cliente. Lo demás de la orden no se ve afectado.
- **Rotarla:** `k2:<nueva>,k1:<anterior>`. La primera cifra; las demás solo leen. `k1` se retira cuando no queden órdenes abiertas con ella.
- **Si falta o está mal escrita:** la API arranca y solo ese campo queda desactivado, con el error `SERVICE_SECRET_UNAVAILABLE`. Nunca se guarda sin cifrar ni con una clave por defecto: la base rechaza cualquier valor que no tenga el formato cifrado.

## Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). Nadie puede crear órdenes. |
| API nueva sin la migración | **No debe pasar:** fallan el inventario, «Anonimizar cliente» y el cierre de cuenta. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. El panel anterior ignora los campos nuevos. |
| API anterior + panel nuevo | Funciona. Los campos nuevos no llegan y la ficha se ve como antes. |

**Otros riesgos:**

- **Bloqueo breve.** Los 5 CHECK recreados revisan todas las filas de movimientos, unidades vendidas, eventos de unidades y eventos de garantías. La consulta 3 dice cuántas son.
- **El IMEI borrado no vuelve.** Al anonimizar un cliente con una reparación en garantía, ya no se podrá comprobar el equipo por IMEI. El aviso lo dice antes de confirmar.
