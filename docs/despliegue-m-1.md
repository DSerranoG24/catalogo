# Despliegue de M-1

M-1 permite que cada tienda tenga su propia marca y añade la plantilla «Tecnología Pro». Diseño: [contrato de Catálogo, 13](catalog-contract.md#13-m-1-tienda-con-marca-propia-y-plantilla-tecnología-pro).

| Rama | Migración | Estado |
| --- | --- | --- |
| En `main` por avance rápido de `m-1`, autorizado por el dueño el 23/12/2026 | `20261225100000_store_brand` | **Aplicada en producción por el dueño** (23/12/2026) y publicada |

## Runbook

Preparado el 23 de diciembre de 2026. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261225100000_store_brand` | Una transacción con `lock_timeout` de 5 s. Añade 3 columnas a `catalogs`, con una regla, y admite un tipo más de recibo en `store_operations`. **No cambia ni borra ninguna fila.** |
| API (`m-1`) | `GET` y `PUT /store/brand`, y `design` en la tienda pública con la plantilla nueva. |
| Panel (`m-1`) | Plantilla «Tecnología Pro», editor en Catálogo → Apariencia, icono e imagen para compartir. |

**Requisito:** F2c-7 aplicada (consulta 4) y `main` en `b8b99e3` o posterior.

**Variables de Render y Vercel:** ninguna.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-m-1-preflight.sql`](sql/verify-m-1-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Solo muestra cuentas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 6 antes de migrar:** sus columnas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó M-1 o creó objetos a mano. **Detente** y avisa. |
| 2. Regla de los recibos | 1 fila, `validada = true` y `con_marca = false`. | Otra cosa: **detente** y avisa. |
| 3. Huella | Informativo: anótala. | — |
| 4. Registro de Prisma | F2c-7 con `aplicada = true` y `revertida = false`; ninguna fila de M-1. | Si falta F2c-7: detente. Con una fila de M-1: alguien la aplicó o la intentó (paso 4). |
| 5. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

**Antes de nada, comprueba que la rama activa es `m-1`:**

```powershell
git branch --show-current
```

Desde otra rama, `migrate status` dice que todo está al día, porque esa rama no conoce la migración, y no se aplica nada.

En la misma PowerShell dedicada, dentro de `catalog-api` y con `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261225100000_store_brand`. Si no hay ninguna o hay otra, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 4 filas: 3 columnas y 1 regla. |
| 2 | `con_marca = true`. |
| 3 | Lo mismo que antes, si nadie cambió su tienda entre medias. |
| 4 | Las dos con `aplicada = true` y `revertida = false`. |
| 6 | Todo en 0. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 5). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da `con_marca = false` y la 3 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261225100000_store_brand
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `m-1` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `m-1` falla en la tienda pública y en Catálogo. La API publicada (`b8b99e3`) sí funciona con la migración aplicada (Ensayos).

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **La tienda real se ve igual que antes**, en celular y en PC: nadie cambia de plantilla sin guardar.
4. **En la cuenta de prueba** (ventana privada):
   - Catálogo → Apariencia → «Tecnología Pro»: cambia un color y un texto. La vista previa cambia y la tienda no.
   - «Guardar»: la tienda muestra la marca, su icono en la pestaña y el botón de WhatsApp con su mensaje.
   - Comparte el enlace por WhatsApp contigo mismo: salen el logo, el título y los colores. WhatsApp guarda la imagen anterior un tiempo.
   - Elige otra plantilla y vuelve a «Tecnología Pro»: la marca sigue guardada.
5. Después, en la cuenta real, cuando el dueño quiera estrenar su marca.

### 7. Volver atrás

- **Solo una tienda:** elige otra plantilla en Apariencia. La marca queda guardada.
- **Solo el código:** publica en `main` el SHA anterior (`b8b99e3`, o el que estuviera publicado). Las tiendas con «Tecnología Pro» se ven con la plantilla TECH y su paleta de siempre. La marca no se pierde: vuelve con el código nuevo. Si en ese tiempo el dueño elige otra plantilla, al volver el código nuevo la tienda sigue en «Tecnología Pro» hasta que elija otra vez.
- **La migración:** no hace falta revertirla.

## Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). |
| API nueva sin la migración | **No debe pasar:** fallan la tienda y Catálogo. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. No ofrece la plantilla nueva. |
| Panel nuevo + API anterior | Las tiendas funcionan. «Tu marca» dice que se está publicando y que la tienda sigue igual; se repite unos minutos después (probado en navegador). |

**Otros riesgos:**

- **Bloqueo breve de `catalogs` y `store_operations`** al migrar. Son tablas pequeñas.
- **Dos plantillas con nombre parecido:** «Tecnología clásica» (la de siempre) y «Tecnología Pro» (la nueva).

## Ensayos locales

23/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción):

- `test:m-1-migration-postgres`: la consulta previa de este runbook antes y después de migrar; ninguna fila cambia; la base rechaza los casos inválidos.
- `test:store-brand-postgres`: guardar y leer por HTTP, idempotencia, dos pestañas, otra cuenta, colores inválidos, secciones según los datos, «Lo más vendido» sin cantidades y cierre de cuenta.
- Todas las suites de PostgreSQL de `m-1`: 69 de 69. `inventory-import` pasó al repetirla sola. `c-2-migration` y `platform-metrics` necesitaron un ajuste: comparaban o creaban tiendas sin contar con las columnas nuevas.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- b8b99e3 <carpeta nueva>`): pasan 66 de sus 67 suites, dos al repetirlas (`inventory-import` por carga y `migrate-photos` por carpetas que el ensayo no extrae). La otra, `c-2-migration`, compara la tabla de tiendas columna por columna y ve las tres nuevas: es la prueba antigua, ya ajustada en `m-1`, no la API.
- Navegador: 40 de 40, dos al repetirlas solas.
- API: `npm test` (561) y `build`. Panel: `lint` (0 errores), `test` y `build`.
- **Panel nuevo con la API anterior** (`b8b99e3`, con la migración aplicada), en navegador a 1440 y 375 px: la tienda sigue igual y «Tu marca» avisa sin guardar nada.
