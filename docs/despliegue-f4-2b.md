# Despliegue de F4-2b

F4-2b permite corregir los datos de la recepción de una orden de servicio y borrar la contraseña del equipo sin cancelarla. Los dos cambios quedan en el historial. No tiene pantallas: llegan con F4-4. Diseño: [contrato, sección 18](service-contract.md#18-f4-2b-corregir-la-recepción-y-borrar-la-contraseña).

| Rama | Migración | Estado |
| --- | --- | --- |
| En `main` (código `19044e8`) | `20261216200000_service_intake_changes` | **Aplicada por el dueño**, con `migrate status` al día. Merge y push autorizados |

## Runbook

Preparado el 16 de diciembre de 2026 para que el responsable aplique en producción la migración de F4-2b y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261216200000_service_intake_changes` | Una transacción con `lock_timeout` de 5 s. Añade la columna `service_order_events.changes` (nula), 5 funciones y 2 triggers. Reemplaza un CHECK, que admite dos acciones más, y dos funciones: `service_order_event_guard` y `privacy_update_ok`. No cambia ni borra ninguna fila. |
| API (`f4-2b`) | `POST /api/service-orders/:id/intake` corrige color, IMEI, serial, accesorios, falla y estado físico. `POST /api/service-orders/:id/unlock/delete` borra la contraseña. El cierre de cuenta y «Anonimizar cliente» vacían los valores guardados en el historial. |
| Panel | Ningún cambio. |

**Reglas que aplica la base:**

| Regla | Cómo queda |
| --- | --- |
| Una corrección siempre deja rastro | Si cambia un dato de la recepción sin su evento `INTAKE_EDITED`, o con valores que no son exactamente los de antes y los de después, la base la rechaza. |
| Borrar la contraseña deja quién y cuándo | Sin su evento `UNLOCK_DELETED`, la base lo rechaza. Ese evento no admite motivo ni valores. |
| Solo en órdenes abiertas | Una orden entregada, abandonada o cancelada no cambia. |
| Privacidad | Al cerrar la cuenta o anonimizar al cliente quedan los nombres de los campos corregidos, sin ningún valor. |

**Requisito:** F4-1 (`20261215100000_service_orders`) aplicada (consulta 5) y `main` en `cb6b3e0` o posterior.

**Variables de Render:** ninguna nueva.

**Ensayos locales (16/12/2026, PostgreSQL 17 desechable):**

- `test:f4-2b-migration-postgres`, 10 comprobaciones. Ejecuta la consulta previa de este runbook antes y después de migrar, sobre una orden que ya existía, y comprueba las reglas de la base y la privacidad al cerrar la cuenta y al anonimizar.
- `test:service-orders-postgres`, 15 comprobaciones por HTTP, con la corrección y el borrado de la contraseña.
- `test:s-3-migration-postgres` (49) y `test:f4-1-migration-postgres` (36), con correcciones sembradas.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- cb6b3e0 <carpeta nueva>`): pasan 42 de sus 44 suites. Las 2 que fallan no son fallos de la API con la migración:
  - `test:scheduled-postgres`: el fallo ya conocido (T-3).
  - `test:f4-1-migration-postgres`: 34 de 35. Una comprobación escribe el color directamente en la base sin dejar evento, justo lo que la migración prohíbe. La API publicada nunca cambia esos datos después de recibir el equipo. En `f4-2b` está corregida y pasa.
- Todas las suites de `f4-2b`: pasan 44 de 45; falla `test:scheduled-postgres` (T-3).
- 489 pruebas unitarias y `build` de la API; `lint`, `test` y `build` del panel.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f4-2b-preflight.sql`](sql/verify-f4-2b-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** su columna no existe y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F4-2b o creó objetos a mano. **Detente** y avisa. |
| 2. Reglas que se reemplazan | 3 filas con `con_f4_2b = false`. | Menos de 3: alguien tocó el esquema a mano. **Detente** y avisa. |
| 3. Filas de Servicio técnico | Informativo. Sin pantallas, lo normal es 0. | — |
| 4. Huella de cifras | Informativo: anótala. | — |
| 5. Registro de Prisma | F4-1 con `aplicada = true` y `revertida = false`; ninguna fila de F4-2b. | Sin F4-1: detente. Con una fila de F4-2b: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Solo bloquea tablas de Servicio técnico, y por un momento. Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `f4-2b` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261216200000_service_intake_changes`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 8 filas: 1 columna, 5 funciones y 2 triggers. |
| 2 | 3 filas, todas con `con_f4_2b = true`. |
| 3 y 4 | Lo mismo que antes, si nadie trabajó entre medias. |
| 5 | F4-1 y F4-2b con `aplicada = true` y `revertida = false`. |
| 7 | `correcciones_con_valores = 0`. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da 3 con `false` y la 4 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261216200000_service_intake_changes
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f4-2b` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f4-2b` falla al recibir o abrir una orden, en «Anonimizar cliente» si el cliente tiene órdenes y en el trabajo de cierre de cuenta.

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura): consulta 4, la misma huella si no hubo actividad; consulta 7, 0.
4. El panel se ve igual que antes. Las rutas nuevas se prueban desde el panel en F4-4.

### 7. Volver atrás

- **Solo el código:** `cb6b3e0` funciona con la migración aplicada. Es válido **mientras nadie haya corregido una recepción**: la limpieza de privacidad de esa versión no conoce la columna nueva y dejaría los valores en el historial. Antes de volver, comprueba que esta consulta da 0:

  ```sql
  SELECT count(*) FROM service_order_events WHERE changes IS NOT NULL;
  ```

  Si no da 0, no vuelvas atrás sin revisarlo.
- **La migración:** no hace falta revertirla. Si hubiera que quitarla, se necesita una migración nueva. No se borra a mano.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior (`cb6b3e0`) | Funciona igual que antes (ensayado). Nadie puede corregir una recepción todavía. |
| API nueva sin la migración | **No debe pasar:** fallan las órdenes, «Anonimizar cliente» con órdenes y el cierre de cuenta. Por eso la migración va antes del push. |
| API nueva + panel anterior, o al revés | Funciona. El panel no cambia. |
