# Despliegue de F4-5

F4-5 permite entregar y cobrar las órdenes de servicio, recibir anticipos y, si el dueño lo activa, fiar. Diseño: [contrato, sección 21](service-contract.md#21-f4-5-entregar-y-cobrar).

| Rama | Migración | Estado |
| --- | --- | --- |
| `f4-5` | `20261217100000_service_charges` | **Aplicada en producción** por el dueño y publicada en `main` (`6025249`, 17/12/2026) |

## Runbook

Preparado el 17 de diciembre de 2026 para que el responsable aplique en producción la migración de F4-5 y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261217100000_service_charges` | Una transacción con `lock_timeout` de 5 s. Añade 3 columnas nulas, el tipo de movimiento `SERVICE_ADVANCE`, 2 índices, 2 llaves foráneas, 2 CHECK, 5 funciones y 2 triggers. `"SaleLine"."inventoryItemId"` pasa a aceptar NULL. Reemplaza 2 CHECK y 4 funciones. No cambia ni borra ninguna fila. |
| API (`f4-5`) | Entregar y cobrar, anticipos, corregir marca y modelo, «quedó instalado», comprobante de entrega y ganancia del mes. Inicio resta los costos de órdenes sin cobro. |
| Panel (`f4-5`) | «Entregar y cobrar», anticipos, servicio rápido en un paso, «Ganancia del mes» y el interruptor de fiado. |

**Columnas nuevas:**

| Columna | Para qué |
| --- | --- |
| `"SaleLine"."serviceOrderId"` | La línea de venta que cobra una orden. Única: una orden, una venta. |
| `customer_credit_entries."serviceOrderId"` | El anticipo de una orden, dentro del saldo a favor del cliente. |
| `service_order_costs."installedAt"` | El repuesto «quedó instalado». |

**Reglas que aplica la base:**

| Regla | Cómo queda |
| --- | --- |
| Una línea vende un artículo o cobra una orden | Nunca las dos cosas ni ninguna. |
| El anticipo está reservado | Mientras la orden esté abierta, el saldo a favor del cliente no puede bajar de sus anticipos. |
| La venta coincide con la orden | Mismo dueño, orden entregada y el mismo total. |
| Corregir la marca o el modelo deja rastro | Sin su evento, con los valores exactos de antes y de después, la base lo rechaza. |

**Requisito:** F4-2b (`20261216200000_service_intake_changes`) aplicada (consulta 5) y `main` en `2cd2e2d` o posterior.

**Variables de Render:** ninguna nueva.

**Ensayos locales (17/12/2026, PostgreSQL 17 desechable):**

- `test:f4-5-migration-postgres`, 9 comprobaciones. Ejecuta la consulta previa de este runbook antes y después de migrar y comprueba las reglas de la base y la privacidad.
- `test:service-charges-postgres`, 12 comprobaciones por HTTP: entrega, utilidad, Cartera, anticipos, devolución y órdenes sin cobro.
- `test:s-3-migration-postgres` (49), `test:f4-1-migration-postgres` (36) y `test:f4-2b-migration-postgres` (10), con cobros y anticipos sembrados.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 2cd2e2d <carpeta nueva>`): 45 de sus 46 suites pasan. La única que falla es `test:scheduled-postgres`, que ya fallaba antes de F4-5 (T-3). Dos fallaron en la primera vuelta por el ensayo, no por la API: `test:migrate-photos-postgres`, porque la carpeta no incluye `sharp` (pasa con `catalog-generator` enlazado), y `test:c-2-migration-postgres`, porque comparaba también la columna nueva y vacía `"SaleLine"."serviceOrderId"` (pasa al excluirla, como ya se excluyen las columnas de F4-1).
- `test:service-browser`, a 1440 y 375 px: recibir con anticipo, reparar, entregar con pago mixto, PDF, servicio rápido en un paso, fiado, Cartera, devolución y ganancia del mes.
- Suites de PostgreSQL de la rama: 47 de 48 pasan; falla solo `test:scheduled-postgres` (T-3). `test:platform-metrics-postgres` superó su límite de tiempo con el equipo cargado y pasa sola. Los 26 recorridos de navegador, las 498 pruebas unitarias de la API, las del panel, `lint` (0 errores), los tipos y las dos compilaciones pasan. La API no tiene scripts `lint` ni `typecheck`: se usó `npx tsc --noEmit`.
- **API nueva con el panel publicado** (revisado en el código, sin ensayo): durante esos minutos un repuesto «quedó instalado» aparece sin el importe de su línea; el costo total es correcto.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f4-5-preflight.sql`](sql/verify-f4-5-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** sus columnas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F4-5 o creó objetos a mano. **Detente** y avisa. |
| 2. Reglas que se reemplazan | 6 filas con `con_f4_5 = false`. | Menos de 6: alguien tocó el esquema a mano. **Detente** y avisa. |
| 3. Filas que se revisan | Informativo: líneas de venta, movimientos de saldo, eventos y costos. | — |
| 4. Huella de cifras | Informativo: anótala. | — |
| 5. Registro de Prisma | F4-2b con `aplicada = true` y `revertida = false`; ninguna fila de F4-5. | Sin F4-2b: detente. Con una fila de F4-5: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

**Elige un momento sin ventas.** A diferencia de F4-2b, esta migración bloquea por un momento las líneas de venta y el saldo a favor, además de las tablas de Servicio técnico. Una venta que coincida espera unos instantes.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `f4-5` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261217100000_service_charges`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 18 filas: 4 de columna, 1 de enum, 2 índices, 4 reglas, 5 funciones y 2 triggers. |
| 2 | 6 filas, todas con `con_f4_5 = true`. |
| 3 y 4 | Lo mismo que antes, si nadie trabajó entre medias. |
| 5 | F4-2b y F4-5 con `aplicada = true` y `revertida = false`. |
| 7 | 0 en las tres columnas. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da 6 con `false` y la 4 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261217100000_service_charges
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f4-5` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f4-5` falla en Ventas, Cartera, Inicio y Servicio técnico.

### 6. Comprobar el despliegue

Hazlo **antes de cobrar la primera reparación real**: después de ella, volver atrás cuesta más (paso 7).

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **Panel, solo mirar:** Inicio, Historial, Cartera y Servicio técnico abren, y Servicio técnico muestra «Ganancia del mes». En Ajustes → Servicio técnico, «Permitir fiado en reparaciones» está desactivado.
4. **SQL Editor** (solo lectura): consulta 4, la misma huella si no hubo actividad; consulta 7, 0 en las tres columnas.

### 7. Volver atrás

- **Solo el código:** `2cd2e2d` funciona con la migración aplicada, **mientras nadie haya cobrado una orden ni recibido un anticipo**. Esa versión no sabe leer una venta sin artículo y no cuenta los anticipos en el saldo a favor. Comprueba antes que esta consulta da 0 en las dos columnas:

  ```sql
  SELECT (SELECT count(*) FROM "SaleLine" WHERE "serviceOrderId" IS NOT NULL) AS cobros,
         (SELECT count(*) FROM customer_credit_entries WHERE "serviceOrderId" IS NOT NULL) AS anticipos;
  ```

  Si no da 0, no vuelvas atrás: se corrige con una versión nueva.
- **La migración:** no hace falta revertirla. Si hubiera que quitarla, se necesita una migración nueva. No se borra a mano.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior (`2cd2e2d`) | Funciona igual que antes (ensayado). «Entregar» sigue desactivado. |
| API nueva sin la migración | **No debe pasar:** fallan Ventas, Cartera, Inicio y Servicio técnico. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. «Entregar» sigue desactivado. |
| Panel nuevo + API anterior | Funciona. No muestra anticipos ni la ganancia del mes, y en una orden lista avisa que «Entregar» se está publicando. |
