# Runbook: Inventario I-8a, fotos para todas las variantes (`20261210100000_inventory_product_images`)

Preparado el 10 de diciembre de 2026 para que el responsable aplique en producción la migración de I-8a y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6). Contrato: [Inventario, 9.12](inventory-v2-contract.md#912-i-8a-implementada-fotos-para-todas-las-variantes).

**Requisitos:**
1. C-7b (`20261209100000_store_operations`) está aplicada (consulta 4).
2. I-8b está en `main` y desplegada (`299b33e`): es el código con el que convive la migración hasta el push.
3. Ninguna referencia tiene como foto principal la foto de otra cuenta (consulta 2, `foto_de_otra_cuenta` = 0).

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261210100000_inventory_product_images` | Una transacción con `lock_timeout` de 5 s. **Tabla nueva `inventory_product_images`**: las fotos generales de cada referencia (`ownerId`, `productId`, `storagePath`, `alt` de hasta 200 caracteres, `position` de 0 a 7, `isPrimary`). FK a la referencia por `(productId, ownerId)` (una foto nunca apunta a la referencia de otra cuenta) y al dueño, las dos `RESTRICT`. Un índice único parcial deja **una sola principal por referencia**; otro impide el mismo archivo dos veces en una referencia; un trigger rechaza la **novena foto** (`INVENTORY_PRODUCT_IMAGE_LIMIT`). **Copia:** cada referencia con `primaryImageId` recibe una foto general principal que apunta **al mismo archivo** (no se copia nada en Storage); la variante conserva su foto. `primaryImageId` se queda en la base, pero el código nuevo no lo lee ni lo escribe. |
| API (`catalog-api`) | Rutas nuevas de fotos generales y de fotos de variante (contrato 9.12). La tienda, Vender, Inventario y la vista previa de Catálogo eligen la foto con una sola regla: una variante muestra sus fotos o, si no tiene, las generales; la tarjeta muestra la principal general o la de la primera variante con foto. El cierre de cuenta, la limpieza de archivos y la revisión de huérfanos cuentan las fotos generales. |
| Frontend (`catalog-generator`) | En la ficha (pestaña Ficha), «Fotos para todas las variantes» (subir, ordenar, hacer principal, quitar con aviso de lo que sale de la tienda) y «Fotos de esta variante» («Usar para todas», quitar). La tarjeta muestra qué foto usará la tienda. El formulario rápido sube sus fotos como generales. |

**Ensayo local (10/12/2026, PostgreSQL 17):** `test:i-8a-migration-postgres` aplica las 51 migraciones anteriores y siembra 2.001 referencias, 2.000 fotos de variante (una con un texto alternativo de 300 caracteres), 1.501 referencias con `primaryImageId`, precios, un movimiento y una venta. Ejecuta la consulta previa, aplica I-8a en **1,0 s** (incluye el proceso de Prisma) y comprueba:
- 1.501 fotos generales principales, cada una con el archivo y el texto de la foto de su variante (el texto, recortado a 200);
- ventas, existencias, precios, movimientos, referencias y fotos de variante idénticos;
- la base rechaza una segunda principal, una novena foto, la posición 8, la referencia de otra cuenta y el mismo archivo dos veces;
- la consulta 3b detecta una foto principal cambiada por la API anterior después de migrar.

**Bloqueos:** hasta el `COMMIT`, que en el ensayo tardó menos de un segundo, esperan las escrituras que cambian una fila de `inventory_products` o de `users` (las FK nuevas toman ese bloqueo): crear o editar referencias, el alta rápida, el registro y los cambios de la cuenta. Vender, Cartera y la tienda pública no esperan: solo leen. Elige un momento tranquilo.

## Compatibilidad y orden: migración → push inmediato → API *Live*

- **API nueva sin la migración (si se publica antes): se rompe Inventario.** Cada lectura de referencias pide las fotos generales y la tabla no existe: Inventario, Vender, la tienda y Catálogo responden error. **No publiques antes de migrar.**
- **Migración con la API anterior (la ventana hasta que la API nueva esté *Live*):**
  - Todo sigue funcionando: la API anterior no conoce la tabla nueva y sigue usando `primaryImageId`.
  - Si alguien cambia la foto principal de una referencia en la ventana, la copia no la recoge. La consulta 3b lo cuenta; el dueño la elige otra vez en la ficha. No hay pérdida de datos.
  - **Riesgo bajo:** si alguien **borra la foto de una variante** en la ventana y esa foto también es la foto general copiada, la API anterior puede quitar el archivo de Storage, porque no sabe que la foto general lo usa. La foto general queda sin imagen hasta que el dueño suba otra. Por eso el push va justo después de migrar.
  - Un **cierre de cuenta** en la ventana con la API anterior borra los archivos de la cuenta pero no las filas de sus fotos generales. La API nueva repasa cada 5 minutos los cierres ya terminados y las borra sola.
- **API nueva con el panel anterior (Vercel tarda más que Render):**
  - el panel anterior lee `primaryImage`, que ahora es la foto general principal;
  - su «Usar como foto del producto» y las fotos del formulario rápido (`PATCH /inventory/products/:id` con `primaryImageId`) siguen funcionando: la API pone esa foto de la variante como foto general principal, con el mismo archivo;
  - subir o borrar la foto de una variante usa las rutas publicadas, que no cambian.
- **Panel nuevo con la API anterior (Render tarda más que Vercel):**
  - la ficha muestra la foto principal antigua como única foto general;
  - subir, ordenar o quitar fotos generales, «Usar para todas» y quitar la foto de una variante responden 404 y el panel lo explica en español, sin cambiar nada;
  - el formulario rápido crea el producto y avisa «No se pudo subir la foto: súbela desde la ficha del producto».

  Es transitorio: dura hasta que la API nueva esté publicada.

## 0. Preparación (sin tocar producción)

```powershell
git status                           # limpio, en la rama i-8a
git fetch origin
git log --oneline origin/main..i-8a  # lo que se va a publicar
cd catalog-api;          npm.cmd ci; npm.cmd run build; npm.cmd test
cd ..\catalog-generator; npm.cmd ci; npm.cmd run lint; npm.cmd run build; npm.cmd test
```

Opcional, con un clúster local de prueba (nunca producción):

```powershell
cd catalog-api; npm.cmd run build
$env:ALLOW_LOCAL_DB_TESTS = "1"
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:i-8a-migration-postgres
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:product-images-postgres
```

Esperado: `"success": true` en los dos. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-i-8a-preflight.sql`](sql/verify-i-8a-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas. Ejecuta cada `SELECT` por separado.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos de I-8a | 0 filas. | Ya existe alguno y la migración fallaría: **no migres**. |
| 2. Referencias que se copiarán | Informativo: anota `referencias` y `con_foto_principal`. `foto_de_otra_cuenta` = 0. `alt_largo`: textos que se recortarán a 200. | Con `foto_de_otra_cuenta` > 0 la FK nueva rechazaría la copia y la migración fallaría completa. **Detente** y avisa. No corrijas filas a mano. |
| 3 y 3b. Fotos generales | Error «no existe la relación»: la tabla aún no existe. | Si responden cifras, la tabla ya existe: **no migres**. |
| 4. Registro de Prisma | C-7b con `aplicada = true` y `revertida = false`; ninguna fila de I-8a. | Sin C-7b: aplica antes el [runbook de C-7b](despliegue-c-7b.md). Con una fila de I-8a: alguien la aplicó o la intentó (paso 4). |
| 5. Huella de ventas e inventario | Informativo: anota las seis cifras. | — |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

Ten lista la autorización del push (paso 5): la ventana entre este paso y la API nueva *Live* debe ser corta.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `i-8a` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261210100000_inventory_product_images`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`. Sigue con el paso 5 y vuelve después a las consultas del paso 6.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. Busca la causa con la consulta previa: un objeto que ya existe (1), una foto principal de otra cuenta (2) o una transacción larga que agotó los 5 s de espera (6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas y que la 5 da las mismas cifras que antes.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261210100000_inventory_product_images
   ```

5. Resuelta la causa, repite desde el paso 1. Si no la encuentras, **no publiques el código**. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización, publica la rama `i-8a` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura), repite las consultas:

   | Consulta | Esperado después |
   | --- | --- |
   | 1 | 5 filas: la tabla, el índice de la principal, la función y el trigger del límite y la regla de posición. |
   | 2 | Las mismas cifras (si nadie creó referencias entre medias). |
   | 3 | `fotos_generales` = `referencias_con_general` = `principales` = `con_foto_principal` del paso 1 (más, si alguien ya subió fotos con la API nueva). |
   | 3b | `0`. Más de 0: alguien cambió una foto principal con la API anterior en la ventana. Anota el número; el dueño la elige otra vez en la ficha. |
   | 4 | C-7b e I-8a con `aplicada = true` y `revertida = false`. |
   | 5 | Las mismas cifras, si nadie vendió ni movió existencias entre medias. |

4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - Inventario → una referencia con varias variantes → Ficha. «Fotos para todas las variantes» muestra la foto principal antigua con «Principal», y «Foto de la tarjeta en la tienda» dice «La foto principal de arriba».
   - Sube una segunda foto general, muévela primera con las flechas y comprueba que la lista de Inventario muestra la nueva foto.
   - En una variante con foto propia, pulsa «Usar para todas»: la foto pasa al final de las fotos generales sin subir nada y deja de ser de la variante.
   - Pulsa «Quitar» en una foto general: antes de confirmar dice cuántas variantes se quedan sin foto y si el producto sale de la tienda. Cancela.
   - Abre la tienda pública de la cuenta de prueba: la variante sin fotos propias muestra las generales; la que tiene fotos propias muestra solo las suyas.
   - Vender: la tarjeta y la línea del ticket muestran la foto que corresponde a la variante.

## 7. Volver atrás

- **Solo el código:** publica en `main` el SHA anterior (I-8b, `299b33e`). La API anterior no conoce la tabla nueva y sigue usando `primaryImageId`; las fotos generales subidas con I-8a se quedan en la base, pero no se ven hasta volver a publicar I-8a.
- **La migración:** no se revierte. Es aditiva y la API anterior no la necesita ni la estorba. Borrar la tabla perdería las fotos subidas con I-8a.

## Deuda

- Retirar `inventory_products.primaryImageId` (columna, FK y trigger de I-2) en una migración posterior, cuando ninguna versión publicada lo use. Antes, comprobar que ningún panel antiguo sigue abierto (el *shim* de `PATCH` lo traduce a una foto general).
