# Despliegue de F2c-5b

Con F2c-5b, el IMEI de una compra anulada se puede volver a registrar, como un equipo nuevo. La migración cambia la forma en que la base exige que un IMEI sea único. Diseño: [contrato de Compras, 21](purchases-contract.md#21-f2c-5b-el-imei-de-una-compra-anulada-se-puede-volver-a-registrar).

| Rama | Migración | Estado |
| --- | --- | --- |
| En `main` por avance rápido de `f2c-5b`, autorizado por el dueño el 23/12/2026 | `20261223200000_release_voided_identity` | **Aplicada en producción por el dueño** (23/12/2026) y publicada |

## Runbook

Preparado el 23 de diciembre de 2026 para que el responsable aplique en producción la migración de F2c-5b y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261223200000_release_voided_identity` | Una transacción con `lock_timeout` de 5 s. En `inventory_units`: 1 columna vacía, 1 regla, 3 índices normales y 3 únicos parciales, que sustituyen a los 3 únicos de hoy. Cambia la función `inventory_unit_guard`. **No cambia, reescribe ni borra ninguna fila.** |
| API (`f2c-5b`) | El control de IMEI repetido no cuenta los equipos de compras anuladas. La búsqueda por IMEI abre el equipo vigente y dice en qué compras anuladas estuvo. |
| Panel (`f2c-5b`) | Quita el aviso «no se podrán volver a registrar» y muestra «También estuvo en la compra anulada CP-000N». |
| Copia de seguridad (B-1) | Sin cambios. |

**Requisito:** F2c-1 y F2c-2b aplicadas (consulta 6) y `main` en `7ad1bcb` o posterior.

**Variables de Render:** ninguna.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f2c-5b-preflight.sql`](sql/verify-f2c-5b-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra ningún IMEI ni datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 8 antes de migrar:** su columna no existe y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F2c-5b o creó objetos a mano. **Detente** y avisa. |
| 2. Índices únicos de hoy | 3 filas. | Menos de 3: alguien tocó el esquema a mano. **Detente** y avisa. |
| 3. Equipos | Informativo: anota las cifras. | — |
| 4. Identidades repetidas | 0 en las tres. | Otra cifra: **detente** y avisa. |
| 5. Huella de cifras | Informativo: anótala. | — |
| 6. Registro de Prisma | F2c-1 y F2c-2b con `aplicada = true` y `revertida = false`; ninguna fila de F2c-5b. | Si falta una: detente. Con una fila de F2c-5b: alguien la aplicó o la intentó (paso 4). |
| 7. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Hazlo con poca actividad: mientras corre, lo que lee o mueve equipos con IMEI espera.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

**Antes de nada, comprueba que la rama activa es `f2c-5b`:**

```powershell
git branch --show-current
```

Desde otra rama, `migrate status` dice que todo está al día, porque esa rama no conoce la migración, y no se aplica nada (pasó en F2c-2b).

En la misma PowerShell dedicada, dentro de `catalog-api` y con `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261223200000_release_voided_identity`. Si no hay ninguna o hay otra, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 8 filas: 1 columna, 1 regla y 6 índices. |
| 2 | 0 filas. |
| 3, 4 y 5 | Lo mismo que antes, si nadie vendió, compró ni movió inventario entre medias. |
| 6 | Las tres con `aplicada = true` y `revertida = false`. |
| 8 | 0 en las dos cuentas. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 7). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da 3 y la 5 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261223200000_release_voided_identity
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f2c-5b` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f2c-5b` falla al leer equipos con IMEI (columna nueva). La API publicada (`7ad1bcb`) sí funciona con la migración aplicada (Ensayos).

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura): consulta 5, la misma huella si no hubo actividad; consulta 8, 0 en las dos.
4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - Registra una compra con un equipo y su IMEI, y anúlala: el aviso dice que se puede volver a registrar.
   - Registra otra compra con el mismo IMEI: entra.
   - Busca el IMEI en Inventario: abre el equipo disponible y dice «También estuvo en la compra anulada CP-000N».
   - Regístralo una tercera vez: lo rechaza.
5. **SQL Editor:** la consulta 8 da `equipos_liberados` = 1 y `liberados_sin_anulacion` = 0.

### 7. Volver atrás

- **Solo el código:** publica en `main` el SHA anterior (`7ad1bcb`, o el que estuviera publicado). Funciona con la migración aplicada. Desde ese momento, los IMEI de compras anuladas vuelven a rechazarse. Los equipos ya registrados otra vez se siguen vendiendo; la búsqueda por su IMEI puede abrir primero el anulado.
- **La migración:** no hace falta revertirla. Los índices únicos de antes **no se pueden volver a crear** si ya hay un IMEI registrado dos veces. No se borra nada a mano.

## Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). |
| API nueva sin la migración | **No debe pasar:** falla lo que lee equipos con IMEI. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. Al anular aún sale el aviso viejo, pero el IMEI sí se puede volver a registrar. |
| Panel nuevo + API anterior | Registrar un IMEI de una compra anulada se rechaza sin guardar nada; se repite unos minutos después. |

**Otros riesgos:**

- **Bloqueo breve.** Crear los índices recorre todos los equipos y los bloquea mientras tanto. Con 20.005 equipos, el comando entero tardó entre 1,3 y 2 s en local.
- **Una baja por otra causa sigue ocupando su IMEI.** Es lo pedido: solo se libera el de una compra anulada.

## Ensayos locales

23/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción):

- `test:f2c-5b-migration-postgres`, 6 comprobaciones: la consulta previa de este runbook antes y después de migrar, con equipos en varios estados y uno de una compra anulada antes de migrar; ninguna fila cambia ni se reescribe; un segundo `migrate deploy` no hace nada; y la base rechaza los casos inválidos.
- `test:release-imei-postgres`, 7 comprobaciones ([contrato, 21.8](purchases-contract.md#218-pruebas)).
- `test:backup-postgres` pasa: la copia y su huella (B-1) funcionan sin cambios.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 7ad1bcb <carpeta nueva>`): pasan sus 62 suites; 57 en la primera vuelta y cinco al repetirlas. A cuatro (`migrate-photos`, `payables`, `purchase-void` y `backup`) les faltaban `catalog-generator` o `scripts/respaldo`, que el ensayo no extrae. `test:inventory-import-postgres` falló mientras corrían a la vez las suites de navegador y pasó sola.
- Todas las suites de PostgreSQL de `f2c-5b`: 61 de 64 en la primera vuelta, con cuatro a la vez, y las otras tres al repetirlas solas. `test:inventory-import-postgres` recibió un 503 por la carga; `test:store-inventory-postgres` dio su fallo ocasional conocido («770»); `test:inventory-units-postgres` encontró transacciones de otras suites en su consulta previa.
- Navegador: 37 de 37 en la primera vuelta.
- API: `npm test` (545) y `build`. Panel: `lint` (0 errores), `test` y `build`.
