# Despliegue de F2c-7

F2c-7 permite devolver mercancía al proveedor, con crédito o reembolso, y hace que cada celular vendido use su propio costo. Diseño: [contrato de Compras, 23](purchases-contract.md#23-f2c-7-devoluciones-al-proveedor-saldo-a-favor-y-costo-por-equipo).

| Rama | Migración | Estado |
| --- | --- | --- |
| En `main` por avance rápido de `f2c-7`, autorizado por el dueño el 23/12/2026 | `20261224100000_supplier_returns` | **Aplicada en producción por el dueño** (23/12/2026) y publicada |

## Runbook

Preparado el 23 de diciembre de 2026 para que el responsable aplique en producción la migración de F2c-7 y después publique el código. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261224100000_supplier_returns` | Una transacción con `lock_timeout` de 5 s. Crea 4 tablas vacías, 3 tipos y 5 columnas, y amplía 5 reglas para admitir una devolución. **No reescribe ni borra ninguna fila.** |
| API (`f2c-7`) | Rutas `/supplier-returns`, saldo a favor en compras y abonos, y costo propio de cada equipo al vender. |
| Panel (`f2c-7`) | «Devolver al proveedor», saldo a favor, avisos de Gastos y «Enviar al proveedor», y ajustes de Inicio. |
| Copia de seguridad (B-1) | La huella suma lo devuelto y el saldo a favor. Una copia anterior sigue sirviendo. |

**Requisito:** F2c-1, F2c-2b y F2c-5b aplicadas (consulta 5) y `main` en `3378af1` o posterior.

**Variables de Render:** ninguna.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f2c-7-preflight.sql`](sql/verify-f2c-7-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Solo muestra cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** sus tablas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F2c-7 o creó objetos a mano. **Detente** y avisa. |
| 2. Reglas que se amplían | 5 filas, todas con `con_devoluciones = false`. | Otra cosa: **detente** y avisa. |
| 3. Filas que se revisan | Informativo: anota las cifras. | — |
| 4. Huella de cifras | Informativo: anótala. | — |
| 5. Registro de Prisma | F2c-1, F2c-2b y F2c-5b con `aplicada = true` y `revertida = false`; ninguna fila de F2c-7. | Si falta una: detente. Con una fila de F2c-7: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Hazlo con poca actividad: mientras corre, lo que mueve existencias o registra abonos a proveedores espera.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

**Antes de nada, comprueba que la rama activa es `f2c-7`:**

```powershell
git branch --show-current
```

Desde otra rama, `migrate status` dice que todo está al día, porque esa rama no conoce la migración, y no se aplica nada.

En la misma PowerShell dedicada, dentro de `catalog-api` y con `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261224100000_supplier_returns`. Si no hay ninguna o hay otra, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 12 filas: 4 tablas, 3 tipos y 5 columnas. |
| 2 | 5 filas, todas con `con_devoluciones = true`. |
| 3 y 4 | Lo mismo que antes, si nadie vendió, compró ni movió inventario entre medias. |
| 5 | Las cuatro con `aplicada = true` y `revertida = false`. |
| 7 | Todo en 0. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da `con_devoluciones = false` en las cinco y la 4 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261224100000_supplier_returns
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f2c-7` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f2c-7` falla en Compras, «Lo que debo», Inicio y los movimientos. La API publicada (`3378af1`) sí funciona con la migración aplicada (Ensayos).

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura): consulta 4, la misma huella si no hubo actividad.
4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - Registra una compra fiada y devuelve una parte con crédito: la deuda y las existencias bajan.
   - Registra una de contado y devuelve algo con crédito: el proveedor queda con saldo a favor. Úsalo en otra compra.
   - Revierte la primera devolución: todo vuelve a como estaba.
   - Vende un celular con costo propio distinto del promedio: la utilidad usa el suyo.
   - Inicio muestra «Devuelto al proveedor» sin bajar «Invertido en mercancía».

### 7. Volver atrás

- **Solo el código:** publica en `main` el SHA anterior (`3378af1`, o el que estuviera publicado). Funciona con la migración aplicada y con devoluciones ya registradas, con estas diferencias:
  - Lo pagado con saldo a favor o con devoluciones cuenta como «Pagado a proveedores» en Inicio y sale como «Abono».
  - No se ven ni se usan los saldos a favor. No se pierden: vuelven con el código nuevo.
  - No hay que anular compras que tengan devoluciones: la API anterior no las conoce.
- **La migración:** no hace falta revertirla. Con devoluciones registradas no se puede quitar sin perder datos. No se borra nada a mano.

## Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). |
| API nueva sin la migración | **No debe pasar:** fallan Compras, Inicio y los movimientos. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. No ofrece devolver. |
| Panel nuevo + API anterior | No ofrece devolver desde una compra ni muestra saldos. Elegir un proveedor registrado en «Enviar al proveedor» se rechaza sin guardar nada; se repite unos minutos después. |

**Otros riesgos:**

- **Bloqueo breve.** Ampliar las reglas revisa todos los movimientos y los bloquea mientras tanto. Con 20.003 movimientos, el comando entero tardó 1,7 s en local.
- **La utilidad de los celulares cambia desde la publicación.** Cada venta nueva con IMEI usa el costo de su equipo y no el promedio. Las pasadas no se recalculan.

## Ensayos locales

23/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción):

- `test:f2c-7-migration-postgres`, 5 comprobaciones: la consulta previa de este runbook antes y después de migrar, sobre datos de la API publicada; ninguna fila cambia ni se reescribe; un segundo `migrate deploy` no hace nada; y la base rechaza los casos inválidos.
- `test:supplier-returns-postgres`, 18 comprobaciones ([contrato, 23.8](purchases-contract.md#238-compatibilidad-y-pruebas)).
- `test:backup-postgres` y `test:s-3-migration-postgres` pasan con las tablas nuevas.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 3378af1 <carpeta nueva>`): pasan sus 65 suites; 59 en la primera vuelta y seis al repetirlas. A cinco (`migrate-photos`, `payables`, `purchase-void`, `release-imei` y `backup`) les faltaban `catalog-generator` o `scripts/respaldo`, que el ensayo no extrae. `test:store-inventory-postgres` falló una vez y pasó sola; no se guardó el detalle, y ya tiene un fallo ocasional anotado en el [estado](estado.md).
- Todas las suites de PostgreSQL de `f2c-7`: 67 de 67. `test:inventory-import-postgres` pasó de su límite de tiempo con otras a la vez (20,3 s) y pasó sola.
- Navegador: 39 de 39, cuatro al repetirlas ([pruebas](testing.md)).
- API: `npm test` (554) y `build`. Panel: `lint` (0 errores), `test` y `build`.
