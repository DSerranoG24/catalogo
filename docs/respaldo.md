# Copia de seguridad en tu computador

Copia automática de la base de producción en tu PC, con una prueba real de que se puede restaurar. Los scripts están en `scripts/respaldo/`. **Solo leen producción.** Los ejecutas tú: nadie más se conecta a esa base.

| Script | Qué hace |
| --- | --- |
| `configurar.mjs` | Guarda la carpeta, el servidor y el usuario en `%APPDATA%\vitrinaya\respaldo.json`. Nunca contraseñas. |
| `respaldar.mjs` | Hace la copia y anota su «huella»: ventas, total vendido, variantes, stock, clientes, órdenes de servicio, compras, total comprado y deuda con proveedores (desde F2c-1), última migración y número de filas de cada tabla. Las copias anteriores a F2c-1 no tienen esas tres cifras: `verificar` no las compara. Desde A-1a también cuenta los negocios y sus miembros; con las copias anteriores tampoco se comparan. |
| `verificar.mjs` | Restaura la última copia en la base local `vitrinaya_restauracion` y compara la huella. |
| `programar.ps1` | Crea las dos tareas en el Programador de tareas de Windows. |
| `restaurar.mjs` | Emergencia: restaura una copia en una base nueva y vacía de otro proveedor. |

## Primera vez

Abre PowerShell y entra al repositorio:

```powershell
cd C:\Users\danie\Desktop\Catalogo
```

### 1. Comprobar PostgreSQL y Node

```powershell
& 'C:\Program Files\PostgreSQL\17\bin\pg_dump.exe' --version
& 'C:\Program Files\PostgreSQL\17\bin\pg_restore.exe' --version
node --version
```

- La versión de `pg_dump` debe ser **igual o mayor** que la del servidor. La del servidor se ve en Supabase, en el SQL Editor, con `SELECT version();`. Solo importa el primer número.
- Si es menor, `respaldar` se detiene y te lo dice. Instala una versión nueva desde <https://www.postgresql.org/download/windows/>; puede convivir con la anterior y el script usa la más alta que encuentre.
- `verificar` necesita que tu PostgreSQL local esté encendido y sea también de esa versión o posterior.
- Si falta Node, instala la versión 24 desde <https://nodejs.org>.

### 2. Guardar la configuración

1. Elige una carpeta **fuera del repositorio** y que **no se sincronice con la nube** (OneDrive suele incluir Escritorio y Documentos). Por ejemplo, `C:\Respaldos\vitrinaya`, o un disco externo que esté siempre conectado.
2. En Supabase, botón **Connect** → **Session pooler**, copia solo el *host* y el *user*.
3. Ejecuta, con tus datos:

   ```powershell
   node scripts\respaldo\configurar.mjs --carpeta "C:\Respaldos\vitrinaya" --servidor "EL_HOST.pooler.supabase.com" --usuario "postgres.EL_REF"
   ```

No escribas aquí la contraseña ni la URL completa: la terminal guarda un historial. Opciones que casi nunca hacen falta: `--puerto` (5432), `--base` (`postgres`), `--local-puerto` (5432), `--local-usuario` (`postgres`) y `--pg-bin`.

El puerto **6543** (*Transaction pooler*) no sirve para copias y se rechaza. La conexión directa (`db.….supabase.co`) también vale, pero necesita IPv6.

### 3. Guardar las contraseñas en `pgpass.conf`

Es el archivo estándar de PostgreSQL. Los scripts no lo abren; lo leen los programas de PostgreSQL.

```powershell
New-Item -ItemType Directory -Force "$env:APPDATA\postgresql" | Out-Null
notepad "$env:APPDATA\postgresql\pgpass.conf"
```

1. Si el Bloc de notas pregunta si quieres crear el archivo, di que sí. Si ya tenía líneas, no las borres.
2. Pega las dos líneas que mostró `configurar`: la primera es de Supabase y la segunda, de tu PostgreSQL local.
3. Cambia cada `CONTRASEÑA_…` por la real. Si tiene `:` o `\`, escribe una `\` delante de cada uno.
4. Guarda y cierra. El archivo debe llamarse `pgpass.conf`, no `pgpass.conf.txt`.

**No pegues esas líneas en ningún chat, correo ni archivo del repositorio.** Si olvidaste la contraseña de Supabase, puedes cambiarla en *Database → Settings*; entonces cambia también `DATABASE_URL` en Render, o la API dejará de funcionar.

En lugar de `pgpass.conf`, puedes definir la variable `RESPALDO_DATABASE_URL` con la URL. Es peor opción: si la dejas fija, Windows la guarda sin cifrar y la ven todos tus programas.

### 4. Primera copia y primera verificación

```powershell
node scripts\respaldo\respaldar.mjs
node scripts\respaldo\verificar.mjs
```

Debe terminar con **«LA COPIA SIRVE»**. Compara el número de ventas y de clientes con lo que ves en Vitrinaya.

`verificar` borra y vuelve a crear la base local `vitrinaya_restauracion`. No guardes nada ahí. No toca ninguna otra.

### 5. Programarlo

Copia diaria a las 21:00 y verificación los domingos a las 21:30:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\respaldo\programar.ps1 -HoraRespaldo 21:00 -DiaVerificar Domingo -HoraVerificar 21:30
```

Pruébalo en ese momento y mira el resultado:

```powershell
Start-ScheduledTask -TaskName 'Vitrinaya - copia diaria'
Get-Content C:\Respaldos\vitrinaya\registro.txt -Encoding utf8 -Tail 5
```

- Los días van sin tilde: `Miercoles`, `Sabado`.
- La tarea corre con tu usuario y la sesión iniciada. Si el PC estaba apagado, corre cuando lo enciendas e inicies sesión.
- Si se corta la conexión, reintenta sola: hasta 3 intentos, con esperas de 30 segundos y 2 minutos, y borra antes la copia incompleta. El registro dice en qué intento salió. Otros errores (contraseña, disco, versión) no se reintentan: esperar no los arregla.
- Si falla, aparece una ventana de aviso.
- Los scripts se copian a `%LOCALAPPDATA%\vitrinaya\respaldo`, para no depender de la rama del repositorio. Si cambian, repite este paso.
- Para quitar las tareas, sin borrar las copias: `powershell -ExecutionPolicy Bypass -File scripts\respaldo\programar.ps1 -Quitar`.

## Qué guarda la carpeta

- `vitrinaya-AAAA-MM-DD_HHMMSS.dump`: la copia, con la hora de Bogotá.
- `vitrinaya-….huella.json`: cifras, número de filas y suma de control. Sin ella, la copia no se puede verificar: muévelas siempre juntas.
- `registro.txt`: una línea por ejecución con la hora, el resultado, el tamaño y la duración. Sin datos personales.

**Rotación.** Se conservan la última copia de cada uno de los 7 días más recientes y, de antes, la última de cada una de las 4 semanas más recientes (lunes a domingo). Cubre algo más de un mes. Solo se borra después de una copia buena, y nunca un archivo con otro nombre. Si haces una copia a mano antes de una migración, **cópiala con su huella a otra carpeta**: al final del día solo queda la última de ese día.

## Qué incluye la copia

| | ¿Incluido? | Por qué |
| --- | --- | --- |
| Esquema `public` | Sí, completo | Es todo lo que crea la app: tablas, reglas, triggers y el historial de migraciones |
| `auth`, `storage` y demás esquemas de Supabase | No | La app no los usa: tiene sus propios usuarios en `public.users`. No existen en otro proveedor y harían fallar la restauración |
| Dueños, permisos y roles | No | Son de Supabase. En la base nueva todo queda a nombre del usuario que restaura |
| Políticas RLS, si hubiera | Están en la copia, pero no se restauran | Nombran roles de Supabase. La API entra como dueña de las tablas y no las usa |
| **Fotos** (productos, logos, banners, equipos) | **No** | No están en la base, sino en Cloudflare R2 y en Supabase Storage |
| **Claves de Render** | **No** | Ver el aviso siguiente |

**Guarda aparte, en tu gestor de contraseñas, las variables de Render.** Sin ellas la copia no basta. La más delicada es `SERVICE_SECRET_KEYS`: sin ella, las contraseñas de los equipos en reparación no se pueden leer nunca más.

**Fotos:** las anteriores a P-2 siguen solo en Supabase hasta que ejecutes su [migración a R2](despliegue-p-2.md). Si Supabase bloquea el proyecto antes, no se podrán ver.

**Tamaño:** una base sin datos ocupa 0,5 MB; con 20.000 ventas, 40.000 líneas y 5.000 clientes de prueba, 4,6 MB. Las 11 copias de ese ejemplo suman unos 50 MB. El tamaño real lo dice `respaldar`.

## Restaurar en otro proveedor

Para cuando Supabase no responde o el proyecto desaparece. Ensáyalo una vez con calma, sin tocar Render.

### A. Preparar

1. En Render, suspende el servicio de la API, si aún funciona, para que no entren ventas a la base vieja.
2. Si la base vieja todavía responde, haz una última copia: `node scripts\respaldo\respaldar.mjs`.
3. Crea una base PostgreSQL vacía en el proveedor nuevo, de la misma versión que la anterior o posterior y en una región cercana a la de la API en Render.
   - Puede ser Neon, Render, Railway u otro proyecto de Supabase.
   - Si es Supabase, desactiva la **Data API**: la app no la usa y podría exponer las tablas.
4. Copia su URL **directa** o de sesión. No la del *pooler* en modo transacción.

### B. Restaurar

En una PowerShell nueva, dentro del repositorio. Pide la URL sin mostrarla:

```powershell
$secreta = Read-Host 'URL de la base NUEVA' -AsSecureString
$env:RESTAURAR_DATABASE_URL = [System.Net.NetworkCredential]::new('', $secreta).Password
node scripts\respaldo\restaurar.mjs
```

- Usa la copia más reciente. Para otra: `--copia "C:\Respaldos\vitrinaya\vitrinaya-….dump"`.
- Si la base ya tiene tablas, se detiene sin tocarla. Si la restauración falla a la mitad, no queda nada a medias.
- Debe terminar con **«BASE NUEVA LISTA»**.

Comprueba las migraciones y borra las variables:

```powershell
$env:DATABASE_URL = $env:RESTAURAR_DATABASE_URL
Push-Location catalog-api; npm.cmd exec prisma -- migrate status; Pop-Location
Remove-Item Env:DATABASE_URL, Env:RESTAURAR_DATABASE_URL; $secreta = $null
```

Esperado: `Database schema is up to date!`. Si dice que hay migraciones pendientes, el código es más nuevo que la copia: aplícalas con su runbook antes de seguir.

### C. Apuntar la API a la base nueva

1. En Render → la API → **Environment**, cambia solo `DATABASE_URL` por la URL nueva. Al final agrega `connection_limit=5&max_idle_connection_lifetime=60&connect_timeout=10&pool_timeout=10`, con `?` delante si la URL no tiene parámetros o `&` si ya tiene ([detalle](despliegue-t-4.md#1-revisar-database_url-en-render)).
2. Deja iguales las demás variables, sobre todo `JWT_SECRET` y `SERVICE_SECRET_KEYS`. No cambies nada en Vercel: el panel habla con la API, no con la base.
3. Reactiva el servicio y espera el despliegue.
4. Abre `https://<API>/api/health`: debe responder `"database":"ok"`.
5. Entra al panel y revisa las últimas ventas, el inventario, Cartera y una orden de servicio.
6. Vuelve a registrar lo que pasó entre la copia y la caída: no está en la base nueva.
7. Ejecuta `configurar` con el servidor nuevo y cambia la línea de `pgpass.conf`, para que la copia diaria siga.

**Si algo sale mal antes del punto 6**, vuelve a poner la `DATABASE_URL` anterior. Después, ya no: habría datos en las dos bases.

## Si algo falla

| En `registro.txt` | Qué hacer |
| --- | --- |
| `SIN_CONTRASENA` | Falta la línea en `pgpass.conf`, o el servidor, el puerto o el usuario no son iguales a los de `configurar` |
| `CONTRASENA_RECHAZADA` | La contraseña cambió o está mal escrita. Revisa las `\` delante de `:` y `\` |
| `SIN_CONEXION` | Falló también en los reintentos. Sin internet, Supabase caído o el proyecto pausado. Si es `verificar`, enciende tu PostgreSQL local. Con la conexión directa, prueba el Session pooler |
| `SIN_PG_DUMP`, `VERSION_PG_DUMP`, `VERSION_LOCAL` | Instala una versión más nueva de PostgreSQL (paso 1) |
| `PUERTO_6543` | Usa el puerto 5432 |
| `SIN_ESPACIO` | Libera espacio o cambia de carpeta con `configurar` |
| `COPIA_DANADA`, `COPIA_ILEGIBLE` | El archivo cambió después de crearse o no se puede leer. Revisa el disco, haz otra copia y verifícala |
| `HUELLA_DISTINTA` | No cuentes con esa copia. Haz otra y verifica; si se repite, no borres nada y pide ayuda |
| `COPIA_VIEJA` | La última copia tiene más de 48 horas: la tarea diaria no está corriendo |
| `DESTINO_CON_DATOS`, `VERSION_DESTINO` | Solo al restaurar en otro proveedor: la base nueva ya tiene tablas, o su PostgreSQL es más viejo que el de la copia. Crea otra |
| `SIN_COPIA`, `SIN_HUELLA`, `CONFIGURACION`, `CARPETA_EN_GIT`, `ARGUMENTOS`, `SIN_DESTINO`, `SOLO_LOCAL`, `URL_NO_VALIDA` | La pantalla dice qué falta |

La ventana del aviso no muestra la causa. Para verla, ejecuta el mismo script a mano.

## Límites

- Si el computador se daña o te lo roban, se pierden las copias. Copia la carpeta a un disco externo de vez en cuando.
- Las copias tienen datos de clientes y **no están cifradas**. No las envíes ni las subas. Al anonimizar un cliente o cerrar una cuenta, sus datos siguen en las copias anteriores hasta que la rotación las borra, algo más de un mes después.
- La base `vitrinaya_restauracion` también tiene datos reales y se queda en tu PC hasta la siguiente verificación.
- Entre copia y copia puede perderse hasta un día de trabajo.

**Mejoras posibles, sin implementar:** cifrar las copias (mientras tanto, BitLocker cifra el disco completo si tu Windows lo incluye), una segunda copia en la nube, copiar también las fotos y comprobar el certificado del servidor (hoy la conexión va cifrada con `sslmode=require`).

## Pruebas

- `node --test scripts\respaldo\respaldo.test.mjs`, incluida en `npm.cmd test` de la API: nombres, rotación de 120 días, versiones, huella, conexiones y mensajes sin datos.
- `test:backup-postgres` ([cómo ejecutar las suites](testing.md)): los scripts reales sobre bases locales desechables, incluida la restauración de emergencia.
