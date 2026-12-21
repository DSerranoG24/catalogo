# Despliegue de P-2: fotos en Cloudflare R2

P-2 guarda las fotos en Cloudflare R2. Supabase queda solo para la base de datos. El diseño está en [fotos de productos](product-photos.md#p-2-fotos-en-cloudflare-r2-en-main-sin-migración).

| Fase | Migración de la base | Estado |
| --- | --- | --- |
| P-1 y P-2 | Ninguna | En `main` desde el 15/12/2026 (`0619083`); pasos 1 a 3 hechos |
| P-3: registro de rutas, `--deshacer` y confirmación «BORRAR» | Ninguna | En la rama `p-3`. Publícala antes del paso 4 |

| Cuándo | Qué haces |
| --- | --- |
| Hecho | Pasos 1 a 3: token, variables y publicación. Las fotos **nuevas** ya van a R2 |
| Ya: Supabase está en el plan Pro y no tiene restricción desde el 21/12/2026 | Paso 4: copiar las fotos anteriores a R2 |
| Después de unos días con la tienda bien | Paso 5: borrar las originales de Supabase |

Hasta el paso 4, las fotos anteriores siguen en Supabase. El plan Pro las entrega de nuevo, así que se ven.

Este documento no autoriza a ningún agente a ejecutarlo: lo ejecuta el dueño.

## 1. Crear el token de R2

1. En Cloudflare: **R2 Object Storage → Manage API tokens → Create API token** (los nombres del menú pueden cambiar un poco).
2. Permiso: **Object Read & Write**. No uses «Admin».
3. Limítalo a estos dos buckets: `vitrinaya-public` y `vitrinaya-private`.
4. Sin caducidad, o anota la fecha: cuando caduque no se podrán subir fotos.
5. Al crearlo, Cloudflare muestra **una sola vez** el *Access Key ID* y el *Secret Access Key*. Guárdalos en tu gestor de contraseñas. No los pegues en un chat ni en un archivo del repositorio.
6. Copia también el **Account ID** (32 letras y números), que está en la página de R2.

Comprueba en **Settings** de `vitrinaya-private` que **Public access** esté desactivado, tanto `r2.dev` como los dominios. Ahí irán las fotos de clientes.

## 2. Crear las variables en Render

En el servicio de la API, **Environment**. En Vercel no va ninguna.

| Variable | Valor | Secreta |
| --- | --- | --- |
| `STORAGE_PROVIDER` | `r2`. Decide dónde se guardan las fotos **nuevas**. Con `supabase`, o sin la variable, van a Supabase como hoy | No |
| `R2_ACCOUNT_ID` | El Account ID | No |
| `R2_ACCESS_KEY_ID` | El Access Key ID del token | Sí |
| `R2_SECRET_ACCESS_KEY` | El Secret Access Key del token | **Sí** |
| `R2_PUBLIC_BUCKET` | `vitrinaya-public` | No |
| `R2_PRIVATE_BUCKET` | `vitrinaya-private` | No |
| `R2_PUBLIC_BASE_URL` | `https://pub-1ee3ac29b8c0483cad8cfc41dcc8f72e.r2.dev` | No |

- **No borres** `SUPABASE_URL` ni `SUPABASE_SECRET_KEY`: con ellas se leen y se borran las fotos anteriores.
- Puedes crearlas antes de publicar: el código actual no las usa.
- Si falta una o tiene un formato inválido, la API nueva no arranca, dice en el registro **qué variable** es (nunca su valor) y Render conserva la versión anterior.

## 3. Publicar el código

Con las variables ya creadas, autoriza el merge de `p-2` en `main`. Render y Vercel no terminan a la vez y las dos combinaciones funcionan:

| Combinación | Qué pasa |
| --- | --- |
| API nueva, panel anterior | Las fotos se suben a R2 y se ven. La imagen al compartir un enlace sale sin foto hasta que Vercel termine |
| Panel nuevo, API anterior | Igual que hoy |

Comprueba:

1. Sube una foto a un producto. Se ve en Inventario y en la tienda.
2. En la tienda, clic derecho sobre esa foto → abrir en otra pestaña: la dirección empieza por `https://pub-1ee3…r2.dev/` y no tiene `?token=` ni firmas.
3. En Cloudflare, `vitrinaya-public` tiene dos archivos nuevos: la foto y otro terminado en `.thumb.webp`.
4. Cambia el logo en Mi negocio y descarga una cotización en PDF: sale con el logo.

Si una foto no se puede subir, revisa el token (permiso y buckets) y las siete variables.

## 4. Copiar las fotos anteriores

El script sustituye al de P-1: en el mismo paso reduce la foto, crea la miniatura y la copia a R2.

| Caso | Qué hace |
| --- | --- |
| Pesa más de 300 KB | La reduce a 1600 px y 300 KB como máximo, y la sube a R2 con su miniatura. Los logos quedan en PNG o JPEG, porque el PDF de las cotizaciones no lee WebP |
| Pesa 300 KB o menos | La copia igual, con su miniatura. Si trae datos de la cámara (lugar, fecha, modelo) la vuelve a guardar sin ellos: desde ahora la foto es pública |
| Ya está en R2 | Nada: ni la descarga |
| El archivo no existe o la ruta no se reconoce | No la toca y lo dice |

- Cambia la fila **solo después** de comprobar que la foto y la miniatura están en R2 con el tamaño correcto.
- Antes de cambiar la fila anota la ruta antigua y la nueva en `rutas-fotos-r2.jsonl`, en la carpeta que indicas con `--registro`. Con ese archivo, `--deshacer` vuelve a las originales mientras sigan en Supabase. Solo tiene rutas, nunca nombres, precios ni claves.
- **No borra nada de Supabase.**
- Si se corta, repite el mismo comando: sigue donde iba.
- Gasta egress de Supabase una sola vez: lo que pesan las originales; el ensayo lo calcula.
- No lee archivos `.env` ni muestra claves, direcciones o cuentas.

### Antes de empezar

1. Las fotos anteriores se ven en el panel (Supabase ya no tiene restricción).
2. Los pasos 1 a 3 están hechos y en Render está `STORAGE_PROVIDER=r2`.
3. Las fotos de **Servicio técnico** ya están todas en R2, porque el script no las mueve. En el SQL Editor de Supabase (solo lee), el resultado debe ser 0. Si no, detente:

   ```sql
   SELECT count(*) FROM service_order_photos WHERE "storagePath" !~ '/[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-';
   ```

4. Elige la carpeta del registro, fuera del repositorio y sin sincronizar con la nube, por ejemplo `C:\Respaldos\vitrinaya\fotos`. El script la crea y se niega a usar una dentro de un repositorio.
5. En tu equipo, el repositorio está en `main`, ya con P-3. Desde la raíz:

   ```powershell
   cd catalog-generator; npm.cmd ci
   cd ..\catalog-api; npm.cmd ci; npx.cmd prisma generate; npm.cmd run build
   ```

   La primera línea instala `sharp`, que el script toma del panel.
6. Haz una copia de la base. Con las [copias automáticas](respaldo.md), ejecuta `respaldar` y `verificar` y copia el `.dump` y su `.huella.json` a otra carpeta. Si no las tienes, usa los pasos 2.1 a 2.4 del [runbook de Ventas](despliegue-2026-11-ventas.md#22-abrir-la-powershell-dedicada-y-leer-la-url-sin-eco), que también dejan `DATABASE_URL` comprobada.

   Con las copias automáticas, pon tú `DATABASE_URL` en la terminal con el bloque de 2.2 de ese runbook: comprueba que la URL es del proyecto de producción.

### Pasos

1. En la misma PowerShell del volcado (que deja `DATABASE_URL` puesta y comprobada), en `catalog-api`:

   ```powershell
   $env:SUPABASE_URL = Read-Host 'URL del proyecto (https://<ref>.supabase.co)'
   $k = Read-Host 'Clave secreta de Supabase (SUPABASE_SECRET_KEY de Render)' -AsSecureString
   $env:SUPABASE_SECRET_KEY = [System.Net.NetworkCredential]::new('', $k).Password
   $env:R2_ACCOUNT_ID = Read-Host 'Account ID de Cloudflare'
   $k = Read-Host 'Access Key ID de R2' -AsSecureString
   $env:R2_ACCESS_KEY_ID = [System.Net.NetworkCredential]::new('', $k).Password
   $k = Read-Host 'Secret Access Key de R2' -AsSecureString
   $env:R2_SECRET_ACCESS_KEY = [System.Net.NetworkCredential]::new('', $k).Password; $k = $null
   $env:R2_PUBLIC_BUCKET = 'vitrinaya-public'
   $env:R2_PRIVATE_BUCKET = 'vitrinaya-private'
   $env:R2_PUBLIC_BASE_URL = 'https://pub-1ee3ac29b8c0483cad8cfc41dcc8f72e.r2.dev'
   ```

2. Ensayo. No descarga, no sube y no cambia nada:

   ```powershell
   node dist/scripts/migrate-photos.js --dry-run
   ```

   Lee el resumen. Si el total no se parece a las fotos, logos y banners que tienes, o casi todas salen «Sin archivo en Supabase», **detente**: puede ser otro proyecto. Tampoco sigas si aparece «Fallaron» o «ruta que no se reconoce»: una sola de ellas impide después el paso 5.

3. Copia real:

   ```powershell
   node dist/scripts/migrate-photos.js --ejecutar --registro 'C:\Respaldos\vitrinaya\fotos'
   ```

   Usa siempre la misma carpeta: cada ejecución añade sus líneas al mismo archivo.

   La foto que falla queda como estaba, en Supabase. Si fallan todas, revisa las claves y que Supabase ya responda.

4. Repite el paso 3 hasta que «Reducidas y copiadas» y «Copiadas» digan 0 y no aparezca «Fallaron».

5. Limpia la terminal y ciérrala:

   ```powershell
   Remove-Item Env:DATABASE_URL, Env:SUPABASE_URL, Env:SUPABASE_SECRET_KEY, Env:R2_*
   ```

### Comprobar

Guarda `rutas-fotos-r2.jsonl` hasta terminar el paso 5. Si algo se ve mal, lee «Volver atrás».

- Inventario, Vender, Catálogo, la tienda y un producto de la tienda muestran todas las fotos, los banners y el logo.
- Una cotización en PDF sale con el logo.
- En `/admin` → «Imágenes sin uso» **aparecerán las originales de Supabase**. Es lo esperado: ya nadie las usa. No las borres desde ahí; usa el paso 5, que antes comprueba cada copia.

## 5. Borrar las originales de Supabase

Hazlo unos días después, con la tienda comprobada. **No se pueden recuperar.** Abre otra vez la terminal con las variables del paso 4.1.

1. Haz otra copia de la base, como en «Antes de empezar», punto 6. Luego mira qué borraría:

   ```powershell
   node dist/scripts/migrate-photos.js --delete-source --dry-run
   ```

2. Borrar:

   ```powershell
   node dist/scripts/migrate-photos.js --delete-source
   ```

   Antes de borrar, el script dice cuántos archivos y cuántos MB va a borrar. Solo sigue si escribes `BORRAR`, en mayúsculas. Con cualquier otra respuesta no borra nada.

Antes de borrar comprueba **todas** las fotos en R2. Si una sola sigue en Supabase o está incompleta en R2, no borra ninguna y dice cuántas faltan. Solo borra originales cuya copia está en uso. «Se quedan» cuenta los archivos que ninguna foto usaba: esos se revisan en `/admin` → «Imágenes sin uso».

Cuando en Supabase → Storage no quede ningún archivo, puedes quitar de Render `SUPABASE_URL` y `SUPABASE_SECRET_KEY`. Hazlo solo con `STORAGE_PROVIDER=r2`.

## Volver atrás

| Situación | Qué hacer |
| --- | --- |
| R2 falla al subir | `STORAGE_PROVIDER=supabase` en Render. Las fotos nuevas vuelven a Supabase y las que están en R2 **se siguen viendo**. No borres las variables `R2_*` |
| Hay que volver al código anterior | Evítalo si ya hay fotos en R2: P-1 y las versiones anteriores las buscan en Supabase y no las encuentran. Las fotos no se pierden: se ven otra vez al publicar de nuevo P-2 |
| Después del paso 4, antes del 5 | Las originales siguen en Supabase. En la terminal del paso 4.1: `node dist/scripts/migrate-photos.js --deshacer --registro 'C:\Respaldos\vitrinaya\fotos' --dry-run`; si el número cuadra, el mismo comando sin `--dry-run`. Las filas vuelven a las originales y las copias se quedan en R2, en «Imágenes sin uso»: no las borres si vas a repetir el paso 4, que las reutiliza sin descargar nada. Sin el registro hay que restaurar las rutas desde la copia de la base |
| Después del paso 5 | Las originales ya no existen: `--deshacer` lo dice y no toca esas fotos |

## Cuando tengas dominio propio

1. En Cloudflare, conecta el dominio a `vitrinaya-public`.
2. En **CORS policy** del bucket, deja los orígenes de la tienda.
3. Cambia `R2_PUBLIC_BASE_URL` en Render. Nada más: ni base de datos ni código. Los navegadores descargan cada foto una vez más.

`r2.dev` es temporal: Cloudflare limita su velocidad, no lo recomienda para producción y no usa su caché. Con muchas visitas a la vez, algunas fotos podrían tardar o fallar.
