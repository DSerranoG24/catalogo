# Despliegue de F2c-2b

Con F2c-2b, toda entrada de unidades con costo promedia el costo, igual que una compra. La migración añade a los movimientos de inventario el costo de la variante antes y después de esa entrada. Diseño: [contrato de Compras, 20](purchases-contract.md#20-f2c-2b-toda-entrada-con-costo-promedia).

| Rama | Migración | Estado |
| --- | --- | --- |
| En `main` por avance rápido de `f2c-2b`, autorizado por el dueño el 23/12/2026 | `20261223100000_entry_average_cost` | **Aplicada en producción por el dueño** (23/12/2026) y publicada |

**Aviso para la próxima migración:** aplica siempre desde la rama de la fase. Desde otra rama (pasó con `f2c-1`), `migrate status` dice que todo está al día porque esa rama no conoce la migración. La consulta 1 debe pasar de 0 a 3 filas.

## Runbook

Preparado el 23 de diciembre de 2026 para que el responsable aplique en producción la migración de F2c-2b y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261223100000_entry_average_cost` | Una transacción con `lock_timeout` de 5 s. Añade a `inventory_movements` 2 columnas vacías (`"costBefore"` y `"costAfter"`) y 1 regla (`inventory_movements_cost_average_check`): solo se llenan en una entrada con costo. No recrea nada y no cambia ni borra ninguna fila. |
| API (`f2c-2b`) | Promedian el Excel con entrada, la entrada a mano con costo y la entrada de repuestos. El costo del stock inicial queda en su movimiento. Las ventas en borrador siguen siendo válidas si no cambia el precio. |
| Panel (`f2c-2b`) | Costo opcional en la entrada a mano, costo antes y después en la revisión del Excel y en «Movimientos». |
| Copia de seguridad (B-1) | Sin cambios: la huella no añade cifras. Las columnas nuevas viajan en la copia con el resto de la tabla. |

**Requisito:** F2c-1 (`20261222100000_purchases`) aplicada (consulta 5) y `main` en `dae2f59` o posterior.

**Variables de Render:** ninguna.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f2c-2b-preflight.sql`](sql/verify-f2c-2b-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** sus columnas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F2c-2b o creó objetos a mano. **Detente** y avisa. |
| 2. Regla de F2c-1 de la que depende | 1 fila. | 0 filas: alguien tocó el esquema a mano. **Detente** y avisa. |
| 3. Movimientos que revisa la regla nueva | Informativo: anota las cifras. | — |
| 4. Huella de cifras | Informativo: anótala. | — |
| 5. Registro de Prisma | F2c-1 con `aplicada = true` y `revertida = false`; ninguna fila de F2c-2b. | Sin F2c-1: detente. Con una fila de F2c-2b: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Hazlo con poca actividad: mientras corre, los movimientos de inventario esperan.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `f2c-2b` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261223100000_entry_average_cost`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 3 filas: 2 columnas y 1 regla. |
| 2 | 1 fila. |
| 3 y 4 | Lo mismo que antes, si nadie vendió, compró ni movió inventario entre medias. |
| 5 | F2c-1 y F2c-2b con `aplicada = true` y `revertida = false`. |
| 7 | 0 en las dos cuentas. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas y la 4 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261223100000_entry_average_cost
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f2c-2b` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f2c-2b` falla al leer y escribir movimientos de inventario (columnas nuevas). La API publicada (`dae2f59`) sí funciona con la migración aplicada (Ensayos).

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura): consulta 4, la misma huella si no hubo actividad; consulta 7, 0 en las dos.
4. **En la cuenta de prueba** (ventana privada), nunca en la real, con un producto de 10 unidades y costo $9.000:
   - Existencias → Entrada de 5 con costo 9.500: antes de guardar dice «Costo: $ 9.000 → $ 9.167» y así queda la ficha.
   - En «Movimientos», la entrada muestra su costo y el cambio.
   - Una entrada sin costo no cambia el costo.
   - Un Excel con Costo y sin entrada: la revisión dice «(lo reemplaza)».
5. **SQL Editor:** la consulta 7 ya cuenta la entrada con costo; `sin_costo_previo_distinto` sigue en 0.

### 7. Volver atrás

- **Solo el código:** publica en `main` el SHA anterior (`dae2f59`, o el que estuviera publicado). Funciona con la migración aplicada y con entradas ya promediadas. Desde ese momento, el Excel y los repuestos vuelven a reemplazar el costo; los costos ya promediados se quedan.
- **La migración:** no hace falta revertirla; las columnas quedan sin uso. Si hubiera que quitarla, se necesita una migración nueva. No se borra a mano.

## Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). |
| API nueva sin la migración | **No debe pasar:** falla el inventario. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. La entrada a mano va sin costo y la revisión del Excel muestra el costo ya promediado, sin explicarlo. |
| Panel nuevo + API anterior | Una entrada a mano **con costo** se rechaza y no guarda nada; se repite unos minutos después. Sin costo funciona. |
| Excel revisado antes del despliegue y confirmado después | Se rechaza sin guardar nada y se revisa de nuevo. |

**Otros riesgos:**

- **Bloqueo breve.** La regla nueva revisa todos los movimientos. La consulta 3 dice cuántos son.
- **Cambia lo que hace el Excel.** Quien use «Costo» para corregir un costo en la misma fila que trae una entrada verá un promedio. Para corregirlo, va en una fila sin entrada o en la ficha.

## Ensayos locales

23/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción):

- `test:f2c-2b-migration-postgres`, 5 comprobaciones: la consulta previa de este runbook antes y después de migrar, sobre datos de la API publicada; las filas anteriores quedan intactas; un segundo `migrate deploy` no hace nada; y la regla rechaza los casos inválidos.
- `test:entry-cost-postgres`, 12 comprobaciones: los caminos que promedian ([contrato, 20.9](purchases-contract.md#209-pruebas)).
- `test:backup-postgres` pasa: la copia y su huella (B-1) funcionan sin cambios con las columnas nuevas.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- dae2f59 <carpeta nueva>`): 58 de sus 60 suites pasan en la primera vuelta y las otras dos al repetirlas. `test:migrate-photos-postgres` necesita `catalog-generator` enlazado, como en F2c-1. `test:inventory-import-postgres` falló mientras corrían a la vez las suites de navegador y pasó después (la parte de 200 filas con 30 modelos tardó 18,1 s; su tope es 20 s).
- Todas las suites de PostgreSQL de `f2c-2b`: 60 de 62 en la primera vuelta, con cuatro a la vez, y las otras dos al repetirlas solas. `test:inventory-import-postgres` pasó del tope de 20 s por la carga (24,8 s; sola, 15,6 s). `test:price-cut-postgres` encontró transacciones largas de otras suites en su consulta previa.
- Navegador: 35 de 36 en la primera vuelta. `test:purchases-browser` leyó «…» antes de que cargara el último costo, y pasó al repetirla.
- API: `npm test` (545) y `build`. Panel: `lint` (0 errores), `test` y `build`.
