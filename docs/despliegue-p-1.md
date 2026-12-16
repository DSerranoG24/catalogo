# Despliegue de P-1: fotos ligeras

P-1 reduce lo que Supabase envía por las fotos. El diseño está en [fotos de productos](product-photos.md).

| Rama | Migración | Estado |
| --- | --- | --- |
| `p-1` sobre `main` (`bc999bd`) | Ninguna | Sin publicar |

Son dos pasos independientes: **publicar el código** y, cuando Supabase levante la restricción, **reducir las fotos antiguas** con un script. El código funciona sin el script: mientras una foto antigua no tenga miniatura, las listas muestran la foto completa, como hoy, pero el navegador ya no la descarga otra vez el mismo día.

Este documento no autoriza a ningún agente a ejecutarlo: lo ejecuta el dueño.

## 1. Publicar el código

Sin migración, sin variables nuevas en Render ni en Vercel y sin cambios en Supabase. Render y Vercel no terminan a la vez, y las dos combinaciones funcionan:

| Combinación | Qué pasa |
| --- | --- |
| API nueva, panel anterior | Las listas ya usan miniaturas cuando existen. Una foto de más de 1,5 MB se rechaza con «La foto pesa más de 1,5 MB. Recarga la página…». |
| Panel nuevo, API anterior | El panel envía la foto ya reducida. La API anterior rechaza el archivo adicional y el panel repite el envío sin la miniatura. El script la crea después. |

Comprobación: sube una foto de celular a un producto. Se debe ver derecha y, en Supabase → Storage, quedar en menos de 300 KB, con otro archivo terminado en `.thumb.webp` al lado.

## 2. Reducir las fotos antiguas

### Qué hace el script

Por cada foto, logo o banner guardado en la base:

| Caso | Qué hace |
| --- | --- |
| Pesa más de 300 KB | La descarga, la guarda reducida (1600 px, menos de 300 KB) con su miniatura, cambia las filas que la usan y pone la original en la cola de borrado. Los logos quedan en PNG o JPEG, porque el PDF de las cotizaciones no lee WebP. |
| Pesa 300 KB o menos | No la toca. Solo le crea la miniatura si no la tiene. |
| Ya está lista | Nada: ni la descarga. |
| El archivo no existe o la ruta no se reconoce | No la toca y lo dice. |

- El cambio de filas y el borrado pendiente van en una sola transacción. La original la borra después la API, y solo si ninguna fila la usa.
- Si se corta, se vuelve a ejecutar el mismo comando y sigue donde iba. Nunca queda una fila apuntando a un archivo que no existe.
- Gasta egress una vez: descarga las fotos que reduce (unos 140 MB con las 117 de hoy).
- No lee archivos `.env` y no muestra la URL, la clave ni la cuenta.

### Antes de empezar

1. Supabase ya levantó la restricción: las fotos se ven en el panel.
2. El código de P-1 está publicado, con Render y Vercel en verde.
3. En tu equipo, el repositorio está en la versión publicada. Desde la raíz:

   ```powershell
   cd catalog-generator; npm.cmd ci
   cd ..\catalog-api; npm.cmd ci; npx.cmd prisma generate; npm.cmd run build
   ```

   La primera línea instala `sharp`, que el script toma del panel.
4. Haz el volcado de la base con los pasos 2.1 a 2.4 del [runbook de Ventas](despliegue-2026-11-ventas.md#22-abrir-la-powershell-dedicada-y-leer-la-url-sin-eco). El volcado guarda las rutas, **no los archivos**: la original se borra de Storage. Si quieres conservarlas, descarga antes el bucket desde Supabase (cuenta como otros 141 MB de egress).

### Pasos

1. En la misma PowerShell del paso 2.2 del runbook de Ventas (que deja `DATABASE_URL` puesta y comprobada), en `catalog-api`, escribe la URL del proyecto y lee la clave sin eco:

   ```powershell
   $env:SUPABASE_URL = Read-Host 'URL del proyecto (https://<ref>.supabase.co)'
   $secureKey = Read-Host 'Clave secreta de Supabase (la misma SUPABASE_SECRET_KEY de Render)' -AsSecureString
   $env:SUPABASE_SECRET_KEY = [System.Net.NetworkCredential]::new('', $secureKey).Password; $secureKey = $null
   ```

2. Ensayo. No descarga, no sube y no cambia nada:

   ```powershell
   node dist/scripts/recompress-photos.js --dry-run
   ```

   Lista cada archivo y termina con un resumen: cuántas se reducirían, el ahorro mínimo y el egress que gastaría. Si el total no se parece a 117 fotos y 141 MB, **detente**: puede ser otro proyecto.

3. Ejecución real. `--ejecutar` es la única opción que cambia algo; sin ninguna, el script solo ensaya:

   ```powershell
   node dist/scripts/recompress-photos.js --ejecutar
   ```

   Si alguna falla, queda como estaba: repite el comando. Si fallan todas, revisa la URL, la clave y la restricción de Supabase.

4. Repite el paso 3 hasta que diga «Reducidas: 0» y «Fallaron» no aparezca. Esa pasada no descarga nada.

5. Limpia la terminal y ciérrala:

   ```powershell
   Remove-Item Env:DATABASE_URL, Env:SUPABASE_URL, Env:SUPABASE_SECRET_KEY
   ```

### Comprobación

- Inventario, Vender, Catálogo y la tienda muestran las fotos. Abre también un producto en la tienda y descarga una cotización en PDF con el logo.
- A los pocos minutos, en Supabase → Storage ya no están las originales: la API borra hasta diez cada 30 segundos.
- En `/admin` → «Imágenes sin uso» no debe aparecer nada nuevo al día siguiente.
- Al día siguiente, en Supabase → Usage, el egress diario debe haber bajado.

## Volver atrás

- **El código:** se puede volver a `bc999bd`. Las fotos reducidas se siguen viendo. Las miniaturas quedan sin uso y la API anterior las listaría como archivos de ruta desconocida, que nunca borra.
- **Las fotos:** la original no se recupera, salvo que hayas descargado antes el bucket.
