# Despliegue de A-1c

A-1c guarda **quién hizo cada cosa** en las 22 tablas que no lo guardaban, y la actividad que no dejaba otro rastro. Nadie nota nada: mismas pantallas, cifras y permisos. Diseño: [contrato de Negocio, 8 y 15.2](business-contract.md#152-a-1c-cómo-quedó).

| Rama | Migración | Estado |
| --- | --- | --- |
| `a-1c`, desde `main` en `5674471` | Una: `20261227100000_business_author` | **Aplicada en producción** por el dueño y publicada en `main` (`2f12d47`) el 24/12/2026 |

## Runbook

Preparado el 24 de diciembre de 2026. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

- **Migración `20261227100000_business_author`:** una columna `actorId`, vacía, en 22 tablas; la tabla `business_activity`; y dos funciones. Es una sola transacción: un corte la deja entera sin aplicar.
- **Ninguna fila existente cambia.** Lo anterior queda sin autor, y eso significa «lo hizo el dueño».
- **API (`a-1c`):** al escribir, anota quién actúa. Ninguna respuesta cambia.
- **Panel:** sin cambios.
- **Copia de seguridad:** sin cambios; su huella ya cuenta las filas de todas las tablas.

**Requisito:** las cinco migraciones de A-1a aplicadas (consulta 4) y `main` en `5674471` (A-1b).

**Variables de Render y Vercel:** ninguna.

**Cuándo:** en una hora quieta. No hace falta apagar la app. Si alguien vende justo entonces, la migración espera un hueco hasta 20 segundos.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-a-1c-preflight.sql`](sql/verify-a-1c-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Solo muestra cuentas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 6 antes de migrar:** su columna no existe y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien la intentó o creó objetos a mano. **Detente** y avisa. |
| 2. Requisitos | `tablas = 22`, `miembros = true`, `autores = 23`, `sin_validar = 0`. | Otra cuenta: producción no es como la base ensayada. **Detente** y avisa. |
| 3. Huella | **Anótala completa.** | — |
| 4. Registro de Prisma | Las cinco de A-1a con `aplicada = true` y `revertida = false`; ninguna fila de A-1c. | Con una fila de A-1c: alguien la aplicó o la intentó (paso 4). |
| 5. Transacciones de más de un minuto | 0 filas. | Espera a que terminen. |

### 2. Respaldo: copia obligatoria

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra. La copia diaria ([respaldo](respaldo.md)) no lo reemplaza, pero comprueba que la última verificación salió bien.

### 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

**Antes de nada, comprueba que la rama activa es `a-1c`:**

```powershell
git branch --show-current
```

Desde otra rama, `migrate status` dice que todo está al día, porque esa rama no conoce la migración, y no se aplica nada.

**Usa la conexión directa.** Si tu red no la alcanza (es IPv6), sirve el *Session pooler*, puerto 5432. **Nunca el puerto 6543.** Evita wifi inestable y VPN.

En la misma PowerShell dedicada, dentro de `catalog-api` y con `$env:DATABASE_URL` cargada según 2.2:

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261227100000_business_author`. Si hay otra, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 27 filas: 22 columnas, 2 disparadores, 2 funciones y 1 tabla. |
| 2 | `autores = 46`; lo demás, igual. |
| 3 | **Idéntica a la que anotaste**, salvo lo que se haya vendido o editado entre medias. |
| 4 | Las cinco de A-1a y la de A-1c con `aplicada = true` y `revertida = false`. |
| 6 | `con_autor = 0` y `actividad = 0`. Crecen cuando se publica la API. |

**Data API de Supabase:** la app no la usa. Comprueba en Settings → API que esté desactivada, o que `business_activity` tenga RLS activado igual que tus demás tablas. Las migraciones de este repositorio no activan RLS. La tabla solo guarda identificadores, nombres fijos de acciones y fechas.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

Es una transacción: si falla, **no deja nada a medias**. La app publicada sigue funcionando, así que no hay prisa.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. **El mensaje de Prisma puede confundir:** «current transaction is aborted» no es la causa, es la consecuencia. La causa está en los logs de Postgres de Supabase:

   | En los logs | Qué pasó | Qué hacer |
   | --- | --- | --- |
   | `A1_TABLAS_OCUPADAS` | Durante 20 segundos no hubo ni un hueco sin ventas o consultas. Se rindió antes que frenar a nadie. | Espera a una hora más quieta, mira la consulta 5 y reintenta. |
   | `lock timeout` o `statement timeout` | Una transacción larga | Igual |
   | La conexión se cerró | Red o pooler | Comprueba la conexión y reintenta |
   | Otra cosa (`violates`, `already exists`) | La base no es como se esperaba | **No reintentes.** Avisa. |

3. Repite las consultas 1, 3 y 4: 0 filas en la 1 y la misma huella en la 3.
4. Márcala como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261227100000_business_author
   ```

5. Repite el paso 3. Si vuelve a fallar por la misma causa, para y avisa. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `a-1c` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `a-1c` falla al vender y en casi todo lo que escribe. La API publicada (`5674471`) sí funciona con la migración aplicada (Ensayos), también durante días; lo que escriba mientras tanto queda sin autor, como lo anterior.

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **En tu cuenta:** Inicio, Inventario, Cartera, Compras y Servicio técnico muestran las mismas cifras. Anótalas antes de empezar.
4. **En la cuenta de prueba** (ventana privada): una venta completa, un abono, un gasto y editar un cliente.
5. Repite la consulta 6: `con_autor` y `actividad` son mayores que 0.
6. **Copia de seguridad:** ejecuta `respaldar` y `verificar`.

### 7. Volver atrás

- **Solo el código (lo normal):** publica en `main` el SHA anterior (`5674471`). Funciona con la migración aplicada. No hay que tocar la base.
- **La base**, solo si ella misma diera un problema: con volcado reciente y **el código ya en `5674471`**, pega [`docs/sql/a-1c-vuelta.sql`](sql/a-1c-vuelta.sql) en el SQL Editor. Es una transacción. **Se pierde quién hizo cada cosa** desde que se publicó, y la actividad; ningún otro dato cambia. La marca como revertida, así que se puede volver a aplicar con el paso 3.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). Lo que escribe queda sin autor. |
| API nueva sin la migración | **No debe pasar:** falla al escribir. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona: el panel no cambia y las respuestas son iguales byte a byte. |

- **Bloqueo breve** de las 22 tablas y de las dos de negocios: durante ese instante esperan todas las peticiones con sesión.
- **La red de Supabase no se ha probado.** Prisma envía la migración en un solo mensaje, así que no debería notarse.

## Ensayos locales

24/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción).

| Prueba | Resultado |
|---|---|
| Sin tráfico, datos como producción (3 veces) | 1,6 a 1,7 s con el arranque de Prisma. La migración, entre 0,13 y 0,16 s |
| Sin tráfico, cien veces los datos | 1,7 s; la migración, 0,25 s |
| Con tres cajas vendiendo cada medio segundo, sobre la API publicada (5 veces) | 1,8 a 2,0 s, con hasta 0,46 s de migración contando la espera. **Ninguna petición con error**; la respuesta más lenta, 0,22 s |
| Con tres cajas **sin ninguna pausa** (6 veces) | Termina siempre, en 2,2 a 7,2 s; casi todo es esperar un hueco. La respuesta más lenta, 0,2 s. El único rechazo fue `STOCK_INSUFFICIENT`: la prueba agota las existencias que sembró |
| Conexión cortada mientras espera (3 veces, con una tabla distinta ocupada) | No queda nada. Prisma dice `P3009`, se marca como revertida y el reintento termina en 1,6 a 1,8 s, con la misma huella |
| Cifras | 162 respuestas de Inicio, Inventario, Cartera, Compras y Servicio técnico (146 con datos), de dos cuentas: idénticas byte a byte entre la API publicada antes de migrar, la misma después y la API de `a-1c` |
| Volver atrás y aplicar otra vez | Las reglas de la base quedan idénticas a las de partida y ninguna fila cambia |
| Importar 200 filas con 30 modelos cada una | 15,4 s la API publicada y 13,9 s la de `a-1c`, las dos sobre la base migrada |

**Pruebas:**

- `test:a-1c-migration-postgres` (9 comprobaciones): la consulta previa de este runbook antes y después; la conexión cortada y el reintento; ninguna fila de las 81 tablas se reescribe; 18 pantallas iguales; volver atrás y aplicar otra vez; ventas en curso; autor por transacción; lo del sistema, sin autor; y la actividad, inmutable.
- `test:business-members-postgres` (8 comprobaciones): un miembro que no es el dueño escribe por la API **las 47 columnas de autor**, también las 9 que A-1b no ensayó, y todas quedan a su nombre.
- `test:business-isolation-postgres`: dos cuentas en las 285 rutas de la API. Ni un dato de una llega a la otra.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 5674471 <carpeta nueva>`): 67 de sus 72 suites a la primera. `inventory-import`, `services` y `price-cut` pasan al repetirlas a solas (fallos de carga ya conocidos). `c-2-migration` y `c-7b-migration` comparan filas enteras y ven la columna nueva: pasan con la prueba ya adaptada en `a-1c` y la misma API.
- Todas las suites de `a-1c`: PostgreSQL 73 de 73 (`inventory-import` a solas, como siempre; `platform-metrics` y `a-1a-migration` tras adaptarlas a la tabla y las columnas nuevas); las 16 de navegador con la API real (`store-brand` al repetirla a solas); 566 unitarias de la API y su `build` (no tiene scripts `lint` ni `typecheck`; `build` es `tsc`); y `lint` (0 errores, 4 advertencias de siempre), `test` y `build` del panel. Las de navegador con API simulada no se repitieron: el panel no cambia.

**Sin probar:** la red y el pooler de Supabase.
