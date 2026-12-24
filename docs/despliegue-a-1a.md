# Despliegue de A-1a

A-1a hace que los datos pertenezcan a un **negocio** y no a una persona. Nadie nota nada: mismas pantallas, cifras y permisos. Diseño: [contrato de Negocio, 13](business-contract.md#13-plan-de-migración).

| Rama | Migraciones | Estado |
| --- | --- | --- |
| En `main` por avance rápido de `a-1` (incluye `a-0`), autorizado por el dueño el 24/12/2026 | Cinco, de `20261226100000_businesses` a `20261226140000_business_actor_member` | **Aplicadas en producción por el dueño** (24/12/2026) y publicadas |

## Runbook

Preparado el 24 de diciembre de 2026. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Migración | Cambio |
| --- | --- |
| `20261226100000_businesses` | Crea `businesses` y `business_members`, con un negocio y un dueño por cada cuenta. El negocio tiene **el mismo id** que la cuenta. |
| `20261226110000_business_owns_inventory` | 13 llaves de Inventario pasan de `users` a `businesses`. |
| `20261226120000_business_owns_sales` | 14 llaves de Ventas y Cartera. |
| `20261226130000_business_owns_rest` | 15 llaves del resto. |
| `20261226140000_business_actor_member` | El autor de cada cambio tiene que ser miembro del negocio, y las reglas de cierre miran el negocio. |

- **Ninguna fila existente cambia.** Solo se crean dos filas por cuenta en las tablas nuevas.
- Cada migración es una transacción aparte. Un corte deja esa migración entera sin aplicar y las anteriores puestas, y **la app sigue funcionando así, a medias**.
- **API (`a-1`):** un solo ajuste, leer el nombre del autor en Servicio técnico por la tabla nueva.
- **Panel (`a-1`):** sin cambios.
- **Copia de seguridad:** su huella cuenta además negocios y miembros. Las copias anteriores siguen sirviendo.

**Requisito:** M-1 aplicada (consulta 5) y `main` en `05fd3f5` o posterior.

**Variables de Render y Vercel:** ninguna.

**Cuándo:** en una hora quieta. No hace falta apagar la app. Si alguien vende justo entonces, cada paso espera un hueco hasta 20 segundos.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-a-1a-preflight.sql`](sql/verify-a-1a-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Solo muestra cuentas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** sus tablas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien la intentó o creó objetos a mano. **Detente** y avisa. |
| 2. Llaves hacia las personas | `propiedad = 42`, `autor = 23`, `sin_validar = 0`. | Otra cuenta: producción no es como la base ensayada. **Detente** y avisa. |
| 3. Autores que no son el dueño | Todo en 0. | Algo mayor que 0: el último paso fallaría. **Detente** y avisa. |
| 4. Huella | **Anótala completa.** | — |
| 5. Registro de Prisma | M-1 con `aplicada = true` y `revertida = false`; ninguna fila de A-1a. | Con una fila de A-1a: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | 0 filas. | Espera a que terminen. |

### 2. Respaldo: copia obligatoria

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra. La copia diaria ([respaldo](respaldo.md)) no lo reemplaza, pero comprueba que la última verificación salió bien.

### 3. Aplicar las migraciones

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

**Antes de nada, comprueba que la rama activa es `a-1`:**

```powershell
git branch --show-current
```

Desde otra rama, `migrate status` dice que todo está al día, porque esa rama no conoce las migraciones, y no se aplica nada.

**Usa la conexión directa.** Si tu red no la alcanza (es IPv6), sirve el *Session pooler*, puerto 5432. **Nunca el puerto 6543.** Con M-1 la conexión se cortó a mitad: evita wifi inestable y VPN.

En la misma PowerShell dedicada, dentro de `catalog-api` y con `$env:DATABASE_URL` cargada según 2.2:

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente cinco** pendientes, las de la tabla de arriba. Si falta alguna o hay otra, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`. En local las cinco tardan menos de 3 segundos con el arranque; con la red de por medio, cuenta hasta un minuto.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 15 filas: 2 tablas, 2 tipos, 5 funciones y 6 disparadores. |
| 2 | `propiedad = 0`, `autor = 1`, `sin_validar = 0`. El que queda es el autor de un movimiento de inventario, que comprueba un disparador. |
| 3 | Todo en 0. |
| 4 | **Idéntica a la que anotaste**, salvo lo que se haya vendido o editado entre medias. |
| 5 | M-1 y las cinco con `aplicada = true` y `revertida = false`. |
| 7 | `negocios = miembros = cuentas`; `negocios_mal = 0` y `duenos_mal = 0`. |

**Data API de Supabase:** la app no la usa. Comprueba en Settings → API que esté desactivada, o que `businesses` y `business_members` tengan RLS activado igual que tus demás tablas. Las migraciones de este repositorio no activan RLS. Las dos tablas solo guardan identificadores, rol y fechas.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

Cada migración es una transacción: la que falla **no deja cambios parciales** y las anteriores quedan aplicadas. La app publicada funciona en cualquiera de esos puntos, así que no hay prisa.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009` con el nombre de la que falló: no reintentes a ciegas.
2. **El mensaje de Prisma puede confundir:** «current transaction is aborted» no es la causa, es la consecuencia. La causa está en los logs de Postgres de Supabase:

   | En los logs | Qué pasó | Qué hacer |
   | --- | --- | --- |
   | `A1_TABLAS_OCUPADAS` | Durante 20 segundos no hubo ni un hueco sin ventas o consultas. Se rindió antes que frenar a nadie. | Espera a una hora más quieta, mira la consulta 6 y reintenta. |
   | `lock timeout` o `statement timeout` | Una transacción larga | Igual |
   | La conexión se cerró | Red o pooler | Comprueba la conexión y reintenta |
   | Otra cosa (`violates`, `A1_…`) | Los datos no son como se esperaba | **No reintentes.** Avisa. |

3. Repite las consultas 4 y 5. La huella tiene que ser la misma.
4. Marca **solo la que falló** como revertida, con el nombre que da `P3009`:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back <nombre de la migración que falló>
   ```

5. Repite el paso 3: `migrate deploy` sigue desde esa. Si vuelve a fallar por la misma causa, para y avisa. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `a-1` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `a-1` falla en el detalle de una orden de Servicio técnico y donde lee un autor. La API publicada (`05fd3f5`) sí funciona con la migración aplicada (Ensayos), también durante días.

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **En tu cuenta:** Inicio, Inventario, Cartera, Compras y Servicio técnico muestran las mismas cifras. Anótalas antes de empezar.
4. Abre una orden de Servicio técnico: el historial muestra tu nombre como antes.
5. **En la cuenta de prueba** (ventana privada): una venta completa, un abono y una entrada de inventario.
6. **Registra una cuenta nueva** de prueba y entra. La consulta 7 debe seguir cuadrando, con una más.
7. **Copia de seguridad:** ejecuta `respaldar` y `verificar`. La huella trae «Negocios» y «Miembros de negocios».

### 7. Volver atrás

- **Solo el código (lo normal):** publica en `main` el SHA anterior (`05fd3f5`). Funciona con las migraciones aplicadas. No hay que tocar la base.
- **La base**, solo si ella misma diera un problema: con volcado reciente y **el código ya en `05fd3f5`**, pega [`docs/sql/a-1a-vuelta.sql`](sql/a-1a-vuelta.sql) en el SQL Editor. Son cinco transacciones, de la última migración a la primera. Deja las reglas idénticas a las de antes, no cambia ninguna fila de tus datos y borra las dos tablas nuevas. Marca las cinco como revertidas, así que después se pueden volver a aplicar con el paso 3.
- **Hasta cuándo:** mientras cada negocio tenga una sola persona. Con un segundo miembro o un segundo negocio el archivo se detiene con `A1_YA_HAY_EQUIPO` sin tocar nada. Hoy ninguna pantalla puede crearlos.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| Migraciones aplicadas + API anterior | Funciona igual que antes (ensayado). Registrarse crea el negocio y cerrar la cuenta lo cierra, en la propia base. |
| Solo algunas de las cinco + API anterior | Funciona igual (ensayado con la conexión cortada). |
| API nueva sin las migraciones | **No debe pasar:** falla Servicio técnico. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona: el panel no cambia y las respuestas son iguales byte a byte. |

**Otros riesgos:**

- **Bloqueo breve de `users`** en los cinco pasos: durante ese instante esperan todas las peticiones con sesión. En los ensayos, décimas de segundo.
- **La red de Supabase no se ha probado.** Con más latencia, cada paso retiene los bloqueos lo que tarden sus sentencias en llegar. Prisma envía cada migración en un solo mensaje, así que no debería notarse.

## Ensayos locales

24/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción).

**Tiempos, cortes y cifras:**

| Prueba | Resultado |
|---|---|
| Sin tráfico, datos como producción (3 veces) | 2,0 a 2,1 s las cinco, con el arranque de Prisma. Cada paso, entre 41 y 112 ms |
| Sin tráfico, cien veces los datos | 2,2 s. Cada paso, entre 78 y 163 ms |
| Con tres cajas vendiendo cada medio segundo, sobre la API publicada (5 veces) | 2,4 a 2,7 s. Cada paso, hasta 0,4 s esperando un hueco. **Ninguna venta con error**; la respuesta más lenta, 0,13 s |
| Con tres cajas **sin ninguna pausa** (3 veces) | Dos veces terminó, en 8,1 y 8,5 s. Una vez no hubo hueco en 20 s: `A1_TABLAS_OCUPADAS`, ese paso quedó sin aplicar. En las tres, ninguna venta falló por la migración |
| Conexión cortada en cada uno de los cinco pasos | Los anteriores quedan puestos y el cortado, sin rastro. Prisma dice `P3009`, se marca como revertida y el reintento termina en 1,7 a 1,9 s. Misma huella las cinco veces |
| Cifras antes y después | 162 respuestas de Inicio, Inventario, Cartera, Compras y Servicio técnico (146 con datos), de dos cuentas: idénticas byte a byte entre la API publicada antes de migrar, la misma después y la API de `a-1` |
| Volver atrás y aplicar otra vez | Las reglas de la base quedan idénticas a las de partida y ninguna fila cambia |
| Importar 200 filas con 30 modelos cada una | 16,0 s sin la migración; 15,8 s la API publicada y 16,3 s la de `a-1` con ella. **El 17 % más lento que midió A-0 no se repite** |

**Pruebas:**

- `test:a-1a-migration-postgres` (10 comprobaciones): la consulta previa de este runbook antes y después; la conexión cortada en el paso 3 y el reintento; ninguna fila de las 79 tablas cambia ni se reescribe; 18 pantallas iguales; volver atrás y aplicar otra vez; con ventas en curso; el último dueño, con dos que salen a la vez; y un autor de fuera, rechazado.
- `test:business-isolation-postgres` (6 comprobaciones): dos cuentas en las 285 rutas de la API, 177 de ellas con el id de la otra. Ni un dato de una llega a la otra y ninguna fila cambia. Una ruta nueva sin declarar hace fallar la prueba.
- **La API publicada con las migraciones aplicadas** (`npm.cmd run rehearse:previous-api -- 05fd3f5 <carpeta nueva>`): pasan 68 de sus 69 suites. Siete lo hicieron al repetirlas: `inventory-import` por carga, y las otras seis (`payables`, `purchase-void`, `release-imei`, `supplier-returns`, `backup` y `migrate-photos`) porque el ensayo no extraía `scripts/respaldo`, `sharp` ni un repositorio de Git. La que falta, `platform-metrics`, es la prueba antigua: borra usuarios, y ahora un negocio no se borra. Ya está ajustada en `a-1`.
- Todas las suites de `a-1`: PostgreSQL 71 de 71 (`inventory-import` a solas, como siempre; `price-cut` al repetirla: su consulta previa vio una transacción larga de otra suite de la misma tanda); las 16 de navegador con la API real; 561 unitarias de la API y su `build` (no tiene scripts `lint` ni `typecheck`; `build` es `tsc`); y `lint` (0 errores, 4 advertencias de siempre), `test` y `build` del panel. Las de navegador con API simulada no se repitieron: el panel no cambia.

**Sin probar:** la red y el pooler de Supabase.
