# Runbook: migraciones de Ventas de noviembre de 2026

> **Estado:** según el responsable, las dos migraciones de este runbook (F0b y F0c) se aplicaron en producción el 24/11/2026, y `main` se publicó en `648b1dc`. La migración siguiente, F0d, se aplica con el mismo procedimiento y las diferencias del [anexo F0d](#anexo-f0d-reglas-e-interfaz-de-ventas-20261124210000).

Preparado el 24 de noviembre de 2026 para que el responsable aplique en producción dos migraciones y publique el código que las acompaña. Lo ejecuta **una sola persona**, paso a paso, deteniéndose ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo. Complementa [despliegue](despliegue.md) y [migraciones](migrations.md).

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261124100000_sale_integrity_checks` | 11 CHECK en `"Sale"`, `"SaleLine"` y `"SaleReturnLine"` (importes, ecuaciones y reparto de devoluciones). No modifica datos. |
| `20261124200000_inventory_movements_allow_sale_origin` | Reemplaza `inventory_movements_origin_check` e `inventory_movements_batch_check` para admitir `origin = 'SALE'` con sus referencias obligatorias. **Desbloquea** confirmar, convertir pedidos en confirmados o entregados, cancelar y devolver revendibles, que hoy fallan con 500. |
| Código de la rama `f0b-sale-integrity` | Bloqueo de la venta y de los artículos en orden fijo, reintento idempotente antes de la versión, ensayo PostgreSQL y documentación. Sin cambios de frontend. |

Ambas migraciones se ensayaron el 24/11/2026 sobre la cadena completa de 38 migraciones en PostgreSQL local (`npm.cmd run test:sales-postgres`, 19/19 etapas).

**Compatibilidad:**
- El código actualmente desplegado funciona con el esquema nuevo. Sus totales ya cumplen los CHECK, y en cuanto exista la segunda migración sus movimientos `SALE` empiezan a aceptarse.
- El código nuevo funciona con el esquema actual, salvo los movimientos de venta, que siguen bloqueados como hoy.
- Por eso el orden recomendado es **migraciones → push inmediato**: entre ambos pasos las ventas ya funcionan con el código antiguo, que no bloquea artículos. Mantén esa ventana corta y no confirmes ventas durante ella.

## 0. Preparación (sin tocar producción)

1. Reserva una ventana de poca actividad, de unos 30 minutos.
2. Comprueba que tienes:
   - acceso a Supabase (SQL Editor y *Connect*), Render y Vercel;
   - la cadena de conexión de producción en un gestor seguro. No la pegues en archivos, chats ni terminales con historial compartido;
   - el cliente de PostgreSQL instalado (`pg_dump.exe` y `pg_restore.exe`; en este equipo, `C:\Program Files\PostgreSQL\17\bin`);
   - espacio en disco fuera del repositorio para el volcado.
3. En tu copia local, desde la raíz del repositorio:

   ```powershell
   git status                       # debe estar limpio
   git log --oneline -4 f0b-sale-integrity
   ```

   Deben aparecer, en este orden descendente, el commit F0c (origen `SALE`), el contrato de Gastos y F0b (integridad de Ventas), sobre `0d6de38`.
4. Verifica localmente la versión exacta que se publicará, desde `catalog-api`:

   ```powershell
   git switch f0b-sale-integrity
   npm.cmd ci
   npm.cmd run build
   npm.cmd test
   ```

   Detente si algo falla. Opcional, con un clúster PostgreSQL local de prueba: `'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:sales-postgres`.
5. Anota el commit que hoy sirve producción, para comparar después:
   - **Render:** servicio API → Events → último deploy correcto → SHA.
   - **Vercel:** proyecto → Deployments → Production → SHA.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor del proyecto de producción, abre [`docs/sql/verify-sale-integrity.sql`](sql/verify-sale-integrity.sql). Solo lee: abre una transacción `READ ONLY` y termina en `ROLLBACK`.

El editor de Supabase muestra únicamente el resultado de la **última** sentencia. Ejecuta cada `SELECT` por separado, seleccionando su texto y pulsando *Run*. Fuera de la transacción también son de solo lectura.

| Consulta | Resultado esperado | Si no se cumple |
| --- | --- | --- |
| Reglas (`WITH rules AS …`) | Todas las filas `CHECK` con `violaciones = 0`. Las `DIAGNÓSTICO` pueden ser distintas de 0. | **No migres.** Guarda solo los IDs que aparecen y revísalos antes de decidir. No corrijas importes por SQL sin una decisión explícita. Una violación en `inventory_movements_*` no se puede reparar: el registro de movimientos es inmutable. Escala antes de seguir. |
| Totales de contexto | Conteos de ventas, líneas y líneas devueltas. | Solo informativo. |
| Orígenes de `inventory_movements` | Solo `MANUAL` e `INVENTORY_BATCH`; `con_referencias_de_venta = 0`. | Un origen `SALE` o filas con referencias de venta indican cambios manuales previos: no migres y escala. |
| Restricciones actuales | Aparecen `inventory_movements_batch_check` e `inventory_movements_origin_check` (con `MANUAL` e `INVENTORY_BATCH`). | Si falta alguna o tiene otro nombre, la segunda migración fallará: no migres. |
| Migraciones de este bloque | Sin filas. | Si ya aparecen, alguien las aplicó o intentó aplicarlas: revisa `finished_at` y `rolled_back_at` antes de seguir (ver paso 4). |

Guarda una captura o nota de los resultados, sin datos personales.

## 2. Respaldo: volcado manual obligatorio

El proyecto está en **Supabase Free**, que no tiene respaldos automáticos. Antes de migrar hay que crear un volcado manual y verificarlo. **Sin un volcado verificado, no sigas.** Las migraciones son aditivas y transaccionales, pero el volcado cubre errores de operación.

Alcance del volcado:
- Incluye el esquema `public`: todas las tablas de la aplicación y `_prisma_migrations`.
- **No incluye los objetos de Storage** (imágenes de productos, logos y banners) ni los esquemas que gestiona Supabase (`auth`, `storage`…), que la aplicación no usa para sus datos.
- Contiene datos personales (clientes, pedidos, ventas). Trátalo como confidencial: no lo subas a la nube ni lo compartas, y bórralo cuando ya no haga falta.

### 2.1 Comprobar versiones

1. En el SQL Editor de producción ejecuta `SELECT version();` y anota la versión mayor del servidor (por ejemplo, `PostgreSQL 17.6` → 17).
2. En una PowerShell, comprueba la de tu cliente:

   ```powershell
   & 'C:\Program Files\PostgreSQL\17\bin\pg_dump.exe' --version
   ```

3. Si la versión mayor de `pg_dump` es **igual o mayor** que la del servidor, sigue con 2.2. Si es menor, `pg_dump` se negará a volcar: usa la alternativa de 2.5 con la CLI de Supabase, o instala tú el cliente de PostgreSQL de esa versión y vuelve a este paso.

### 2.2 Abrir la PowerShell dedicada y leer la URL sin eco

Abre una PowerShell **nueva**, dedicada a este despliegue; la usarás también en el paso 3. Ve a `catalog-api` dentro del repositorio y pega el bloque. Pide la URL sin mostrarla y comprueba que corresponde al proyecto de producción antes de ejecutar nada, igual que en [migrations.md](migrations.md#opción-a-proyecto-supabase-de-prueba-plan-free):

```powershell
$expectedRef = Read-Host 'Project ref del proyecto DE PRODUCCIÓN'
$secureUrl = Read-Host 'URI de conexión de PRODUCCIÓN (directa o Session pooler)' -AsSecureString
$databaseUrl = [System.Net.NetworkCredential]::new('', $secureUrl).Password
$uri = [uri]$databaseUrl
$user = [uri]::UnescapeDataString(($uri.UserInfo -split ':', 2)[0])
if (-not (($uri.Host -eq "db.$expectedRef.supabase.co") -or ($user -eq "postgres.$expectedRef"))) {
  $databaseUrl = $null; throw 'La URI no corresponde al Project ref indicado. No se ejecutó nada.'
}
if ($uri.Port -eq 6543) {
  $databaseUrl = $null; throw 'Es el Transaction pooler (6543). Usa la conexión directa o el Session pooler.'
}
$env:DATABASE_URL = $databaseUrl                                    # para Prisma, en el paso 3
$dumpUrl = $uri.GetLeftPart([UriPartial]::Path) + '?sslmode=require' # pg_dump no admite ?schema=
$databaseUrl = $null; $secureUrl = $null; $uri = $null; $user = $null; $expectedRef = $null
```

Comprueba el Project ref en el panel de Supabase antes de escribirlo. `$dumpUrl` es la misma conexión sin los parámetros de Prisma (como `?schema=public`), que `libpq` rechaza. No imprimas ninguna de las dos variables.

### 2.3 Crear el volcado fuera del repositorio

En la misma PowerShell:

```powershell
$pgBin = 'C:\Program Files\PostgreSQL\17\bin'          # la versión comprobada en 2.1
$backupDir = Join-Path $env:USERPROFILE 'Respaldos\catalogo'
$repoRoot = (git rev-parse --show-toplevel) -replace '/', '\'
if ($backupDir.StartsWith($repoRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'La carpeta de respaldo está dentro del repositorio.' }
New-Item -ItemType Directory -Force $backupDir | Out-Null
$backupPath = Join-Path $backupDir ('catalogo-prod-{0}.dump' -f (Get-Date -Format 'yyyyMMdd-HHmm'))
& "$pgBin\pg_dump.exe" --format=custom --schema=public --no-owner --no-privileges --file=$backupPath --dbname=$dumpUrl
if ($LASTEXITCODE -ne 0) { throw 'pg_dump falló. No continúes con la migración.' }
```

`--format=custom` (`-Fc`) produce un archivo comprimido que `pg_restore` puede inspeccionar y restaurar de forma selectiva. Si `pg_dump` falla, sus mensajes pueden mostrar el host, nunca la contraseña. Mientras se ejecuta, la URL es visible en la lista de procesos del equipo: hazlo en tu equipo personal, sin otras sesiones de usuario abiertas.

### 2.4 Verificar y registrar el volcado

```powershell
& "$pgBin\pg_restore.exe" --list $backupPath > "$backupPath.list"
if ($LASTEXITCODE -ne 0) { throw 'El archivo no es un volcado legible. No continúes.' }
$tables = Select-String -Path "$backupPath.list" -Pattern 'TABLE DATA public (_prisma_migrations|"Sale"|"SaleLine"|inventory_movements|inventory_items|orders|users) '
"Tablas clave con datos en el volcado: $($tables.Count) de 7"
$file = Get-Item $backupPath
[pscustomobject]@{
  fecha   = $file.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
  bytes   = $file.Length
  ruta    = $file.FullName
  sha256  = (Get-FileHash $backupPath -Algorithm SHA256).Hash
  pg_dump = (& "$pgBin\pg_dump.exe" --version)
}
```

Esperado: `pg_restore --list` termina sin error y aparecen las 7 tablas clave. Si faltan tablas o el tamaño es anormalmente pequeño, detente.

Anota en tus notas del despliegue la fecha, el tamaño, la ruta, el SHA-256 y la versión de `pg_dump`. **No anotes la URL.** El archivo `.list` contiene solo nombres de objetos y puede quedarse junto al volcado.

### 2.5 Alternativa: CLI de Supabase

Solo si el `pg_dump` local es de una versión menor que el servidor. Requiere la CLI de Supabase y Docker, que no se instalan durante este runbook. En la misma PowerShell:

```powershell
supabase db dump --db-url $dumpUrl -f "$backupDir\catalogo-prod-schema.sql"
supabase db dump --db-url $dumpUrl -f "$backupDir\catalogo-prod-data.sql" --use-copy --data-only
if ($LASTEXITCODE -ne 0) { throw 'supabase db dump falló. No continúes.' }
Select-String -Path "$backupDir\catalogo-prod-schema.sql" -Pattern '_prisma_migrations' -List
Select-String -Path "$backupDir\catalogo-prod-data.sql" -Pattern 'COPY "public"\."Sale"' -List
```

Produce SQL plano en lugar del formato `-Fc`. Se verifica comprobando que ambos archivos existen, no están vacíos y contienen esas tablas. Registra los mismos datos que en 2.4 para cada archivo.

### 2.6 Cómo restaurar desde el volcado (solo si hiciera falta)

Primero, siempre que sea posible, **restaura en otra base** para inspeccionar o recuperar datos concretos sin tocar producción: un proyecto Supabase de prueba o un PostgreSQL local vacío.

```powershell
# $destUrl: URL de una base VACÍA de prueba, leída sin eco con el mismo patrón de 2.2.
& "$pgBin\pg_restore.exe" --no-owner --no-privileges --single-transaction --dbname=$destUrl $backupPath
```

Restaurar **sobre producción** es el último recurso y requiere una decisión explícita:
- se pierden todas las escrituras posteriores al volcado (pedidos, ventas, movimientos, clientes);
- Storage no cambia, así que puede haber imágenes subidas después que queden huérfanas, o referencias a imágenes borradas después.

Si se decide:
1. Detén las escrituras: en Render, suspende el servicio de la API.
2. Haz un volcado nuevo del estado actual (2.3 y 2.4, con otro nombre), para poder conciliar después lo que se perderá.
3. Restaura sobre `public` en una sola transacción. Si algo falla, se revierte todo y producción queda como estaba:

   ```powershell
   & "$pgBin\pg_restore.exe" --clean --if-exists --single-transaction --no-owner --no-privileges --schema=public --dbname=$dumpUrl $backupPath
   if ($LASTEXITCODE -ne 0) { throw 'La restauración falló y se revirtió. Producción no cambió.' }
   ```

4. Comprueba `npm.cmd exec prisma -- migrate status`. Con el volcado previo a este despliegue, las dos migraciones vuelven a figurar como pendientes, coherentes con el esquema restaurado.
5. Reanuda el servicio en Render. Su código es compatible con el esquema anterior (ver «Compatibilidad»).
6. Repite la consulta previa (paso 1) y una prueba de humo.

## 3. Aplicar las migraciones

Continúa en la **misma PowerShell dedicada** del paso 2, dentro de `catalog-api` y con la rama `f0b-sale-integrity` activa:

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

1. `$env:DATABASE_URL` ya contiene la conexión de producción, leída sin eco y validada contra el Project ref en 2.2: directa o *Session pooler*, nunca el *Transaction pooler* (puerto 6543), que no es apto para `migrate`. Si cerraste la ventana, repite 2.2. No edites `.env` ni la imprimas.
2. Confirma que el volcado del paso 2 está verificado y registrado.
3. Ejecuta uno por uno y comprueba `$LASTEXITCODE` tras cada comando:

   ```powershell
   npm.cmd exec prisma -- migrate status
   ```

   Esperado: exactamente dos migraciones pendientes, `20261124100000_sale_integrity_checks` y `20261124200000_inventory_movements_allow_sale_origin`. Si aparece cualquier otra pendiente o una fallida, **detente**.

   ```powershell
   npm.cmd run prisma:migrate:deploy
   npm.cmd exec prisma -- migrate status
   ```

   Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.
4. En el SQL Editor, repite la consulta de **restricciones actuales**: ambas deben incluir `'SALE'`. Repite también la de **migraciones de este bloque**: dos filas con `finished_at` y sin `rolled_back_at`.
5. Retira las variables y cierra esa PowerShell para que la cadena de conexión no quede en la sesión: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

Cada migración va en su propia transacción. Si una falla, **no deja cambios parciales**: la anterior, si terminó, queda aplicada, y la fallida no.

1. `migrate deploy` muestra `P3018` y el nombre de la migración. Un nuevo `deploy` mostrará `P3009` y se negará a continuar hasta resolverla. No reintentes a ciegas.
2. Identifica cuál falló y por qué: repite la consulta previa (paso 1). La causa esperable es una regla `CHECK` con violaciones.
3. Comprueba con la consulta de restricciones que el esquema sigue como antes de esa migración.
4. Marca la migración como revertida, desde la misma PowerShell dedicada:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back <nombre_de_la_migración>
   ```

5. Decide con los datos delante:
   - **Falló `sale_integrity_checks`.** Hay ventas cuyos importes no cuadran. Como la segunda migración no llegó a aplicarse, las ventas siguen bloqueadas igual que antes. No corrijas importes sin decidir qué venta es la correcta. Cuando estén resueltas, vuelve al paso 3.
   - **Falló `inventory_movements_allow_sale_origin`.** La primera queda aplicada, lo cual es seguro, y las ventas siguen bloqueadas. Un movimiento existente incumple las reglas nuevas y no puede borrarse ni editarse. Hace falta revisar el diseño de la restricción antes de reintentar; detente y escala.
6. El registro `_prisma_migrations` conservará la fila revertida (`rolled_back_at`) junto a la del reintento correcto. Es lo esperado y se comprobó en el ensayo.

Si el despliegue de código ya se hizo y la primera migración falla, no pasa nada: el código nuevo funciona con el esquema anterior.

## 5. Publicar el código

Solo después del paso 3 correcto:

```powershell
git switch main
git merge --ff-only f0b-sale-integrity
git push origin main
```

`--ff-only` garantiza que `main` avance a los mismos commits revisados, sin crear un commit nuevo. El push puede disparar despliegues automáticos en Render y Vercel.

## 6. Comprobar Render y Vercel

**Render (API):**
1. Events: un deploy para el SHA del último commit de `f0b-sale-integrity`, en estado *Live*. Si queda *Failed*, revisa el primer error del log de build; la versión anterior sigue atendiendo, y no significa éxito.
2. Logs: arranque sin errores de Prisma ni de conexión.
3. `GET https://<API>/api/health` → 200. Solo prueba la conexión: no acredita el esquema ni las ventas.

**Vercel (frontend):** este bloque no cambia el frontend. Si se crea un deployment para el SHA nuevo, debe quedar *Ready* y asignado al dominio de producción. Si el proyecto omite builds sin cambios, el deployment anterior sigue siendo válido.

Compara ambos SHA con los anotados en el paso 0.

## 7. Prueba de humo en una cuenta de prueba

Hazla en una **cuenta de prueba creada para eso en producción, nunca en la cuenta real del negocio**. La prueba deja registros permanentes (las ventas no se borran y los movimientos de inventario son inmutables). En una cuenta aparte no ensucian el inventario, las ventas ni los totales del negocio.

### 7.0 Crear e identificar la cuenta de prueba

Solo la primera vez; después se reutiliza.

1. Abre una **ventana privada** del navegador para que la sesión de prueba no se mezcle con la de la cuenta real.
2. En la web de producción, entra en `/login` y crea una cuenta nueva con correo y contraseña:
   - **Correo:** una dirección tuya dedicada a pruebas, por ejemplo con alias `tu-usuario+humo-ventas@…` si tu proveedor admite `+`. No uses el correo de la cuenta del negocio ni entres con Google, que se vincula a tu identidad real.
   - **Nombre:** `PRUEBA HUMO — no es un cliente`.
   - **Contraseña:** una única, guardada en tu gestor junto a una nota «cuenta de prueba de producción».
3. No hace falta verificar el correo: una cuenta sin verificar puede usar el panel ([cuentas](accounts.md)). Si lo verificas, confirmas además que el alias recibe correo.
4. Para identificarla, ejecuta en la consola (F12) de la ventana privada:

   ```js
   await fetch("/api/backend/me").then(r => r.json())
   ```

   Anota en tus notas de despliegue el `user.id` y el correo de la cuenta de prueba.
5. No crees catálogos ni publiques productos con esta cuenta: así nada de ella llega al catálogo público ni recibe pedidos. Contará como un usuario más en las métricas de administración.
6. No la cierres al terminar: se reutiliza en próximas pruebas de humo. Si algún día se cierra desde `/dashboard/cuenta`, sus datos se conservan, pero ya no se podrá usar.

### 7.1 Recorrido

Antes de cada paso, comprueba que la ventana privada sigue en la cuenta de prueba (el `GET /api/backend/me` del 7.0 debe devolver su `user.id`).

1. En `/dashboard/inventario` de la cuenta de prueba, crea el artículo **«PRUEBA HUMO VENTAS 2026-11»** con SKU `HUMO-2611`. Regístrale una entrada de 3 unidades y una ficha comercial con precio 1000. En pruebas posteriores, reutiliza el artículo y ajusta las cifras esperadas a su stock actual.
2. En la misma ventana privada, abre la consola del navegador (F12) y pega:

   ```js
   const api = async (path, method = "GET", body) => {
     const r = await fetch(`/api/backend${path}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
     const j = await r.json().catch(() => null); console.log(method, path, r.status, j);
     if (!r.ok) throw new Error(`HTTP ${r.status}`); return j.result;
   };
   const ITEM = (await api("/inventory/items?page=1&q=HUMO-2611")).items.find(i => i.sku === "HUMO-2611").id;
   const key = () => ({ operationId: crypto.randomUUID(), requestId: crypto.randomUUID() });
   const sale = await api("/sales", "POST", key());
   const draft = await api(`/sales/${sale.id}`, "PATCH", { operationId: crypto.randomUUID(), expectedVersion: sale.version, lines: [{ inventoryItemId: ITEM, quantity: 1, unitDiscount: "0" }] });
   const confirmCmd = { ...key(), expectedVersion: draft.version, deliverImmediately: false };
   const confirmed = await api(`/sales/${sale.id}/confirm`, "POST", confirmCmd);
   ```

   Esperado: el último `console.log` muestra `200` y `status: "CONFIRMED"`. Antes de la migración, este paso daba `500 SALE_OPERATION_FAILED`.
3. En Inventario, el artículo debe tener 2 unidades y un movimiento «Confirmación de venta» de 3 → 2.
4. Comprueba el reintento idempotente:

   ```js
   await api(`/sales/${sale.id}/confirm`, "POST", confirmCmd);
   ```

   Esperado: `200`, la misma venta y **ningún** movimiento nuevo (siguen 2 unidades).
5. Cancela:

   ```js
   await api(`/sales/${sale.id}/cancel`, "POST", { ...key(), expectedVersion: confirmed.version, reason: "Prueba de humo despliegue 2026-11" });
   ```

   Esperado: `200`, `status: "CANCELLED"`, 3 unidades y un movimiento de cancelación de 2 → 3.
6. Opcional, devolución desde la interfaz:
   1. Crea otra venta con `deliverImmediately: true` (repite el paso 2 con ese valor). Deja 2 unidades.
   2. En `/dashboard/ventas`, abre la venta y registra una «Devolución total» con 1 revendible y 0 dañadas.
   3. Esperado: venta `RETURNED` y stock 3 de nuevo.
7. Repite la consulta de orígenes (paso 1): ahora aparece `SALE` con sus referencias, procedentes de la cuenta de prueba.
8. Cierra la ventana privada. La cuenta real del negocio no se tocó en ningún paso.

Si un paso falla, anota el código HTTP y `error` (no hay datos personales en esta prueba) y **no reviertas el esquema**: con las migraciones aplicadas, una corrección es hacia adelante.

## 8. Cierre

- Anota en [estado](estado.md) la fecha de aplicación, los SHA publicados, el registro del volcado (fecha, tamaño, ruta, SHA-256; nunca la URL) y el resultado de la prueba de humo.
- El artículo, las ventas y los movimientos de prueba quedan en la cuenta de prueba, identificados por su `user.id`, el nombre `PRUEBA HUMO` y el SKU `HUMO-2611`.
- Conserva el volcado hasta confirmar que producción funciona con normalidad y luego aplica tu política de borrado: contiene datos personales.

## Recuperación de aplicación

- Volver al código anterior es compatible con el esquema nuevo: no necesita revertir las migraciones. Ten en cuenta que el código anterior confirma ventas sin bloquear artículos.
- No elimines las restricciones por SQL para «volver atrás»: quitar la segunda volvería a bloquear las ventas. Cualquier cambio de esquema posterior se hace con una migración nueva revisada.
- Restaurar el volcado sobre producción pierde las escrituras posteriores y no recupera Storage; es el último recurso y requiere una decisión explícita ([procedimiento en 2.6](#26-cómo-restaurar-desde-el-volcado-solo-si-hiciera-falta)).

## Anexo F0d: reglas e interfaz de Ventas (`20261124210000`)

Se despliegan juntos **F0d-1** (reglas de Ventas y migración `20261124210000_sale_partial_returns_and_movement_roles`, [contrato v2.1](sales-contract.md#14-cambios-de-la-versión-21)) y **F0d-2** (pantalla de Ventas en el panel), desde la rama `f0d-sales-ui`. Se siguen los pasos 0 a 8 con estas diferencias. La migración se ensayó el 24/11/2026 sobre la cadena completa de 39 migraciones (`npm.cmd run test:sales-postgres`, 24/24 etapas).

**Qué cambia en la API:**
- solo se cancelan ventas `CONFIRMED`;
- devoluciones parciales y acumulativas, nunca por encima de lo vendido;
- la conversión de pedidos bloquea artículos;
- el hash de idempotencia ya no incluye `requestId`;
- las respuestas de las acciones incluyen líneas y devoluciones, y `GET /sales` y `GET /sales/:id` ahora también incluyen `returns`.

En la base de datos: un CHECK de rol frente a tipo en `inventory_movements`, un índice y dos triggers (devoluciones acumuladas y transiciones de estado). No modifica datos.

**Qué cambia en el panel:** enlace «Ventas» en la cabecera y la pantalla `/dashboard/ventas` completa:
- listado con filtro por estado;
- detalle con líneas, totales, fechas e historial de devoluciones;
- editor de borrador con buscador de inventario;
- confirmar, entregar, cancelar y registrar devoluciones parciales con confirmación de Radix;
- reintento seguro con la misma `operationId`.

**Compatibilidad y orden.** Se mantiene **migración → push**, y ahora también **API antes que frontend**:
- El código publicado hoy (`648b1dc`) funciona con el esquema nuevo: sus movimientos cumplen la regla de rol frente a tipo y sus devoluciones totales cumplen el trigger. Solo un intento de cancelar una venta entregada en la ventana entre migración y push daría 500, que es la regla buscada.
- La API nueva funciona con el esquema actual, porque el servicio ya aplica todas las reglas.
- **El frontend nuevo necesita la API nueva** para mostrar devoluciones. Con la API antigua, `GET /sales` no trae `returns`: el panel trataría cada venta como sin devoluciones (no mostraría «Devuelta parcialmente» ni lo pendiente), aunque el servidor seguiría rechazando devolver de más. Por eso, tras el push, comprueba primero que Render está *Live* y después Vercel.

**Paso 0:** la rama es `f0d-sales-ui`. `git log --oneline -3 f0d-sales-ui` debe mostrar el commit F0d-2 (interfaz) sobre el commit F0d (`fcac86c`, reglas), sobre `648b1dc`.

**Paso 1, consulta previa** ([`verify-sale-integrity.sql`](sql/verify-sale-integrity.sql)):

| Consulta | Esperado antes de F0d | Si no se cumple |
| --- | --- | --- |
| Reglas (`WITH rules AS …`) | Todas las filas `CHECK` en 0, incluida `inventory_movements_sale_role_type_check`. | No migres. Una violación en movimientos no se puede reparar (registro inmutable): escala. |
| Diagnóstico `Sale_cancelled_after_delivery` | **Al menos 1**: la venta de prueba `29b2435…`. No bloquea y no se corrige. Anota los IDs. | Si aparecen ventas reales, anótalas: la migración no las cambia. |
| Otros diagnósticos | En 0. | No bloquean la migración; revisa esas ventas. |
| Roles y tipos | Solo `SALE_CONFIRMATION/OUT`, `SALE_CANCELLATION/IN` y `SALE_RETURN_RESELLABLE/IN`; **ninguna** fila `SALE_RETURN_DAMAGED`. | La migración fallaría: no migres. |
| Objetos de `20261124210000` | 0 filas. | Algún objeto ya existe: no migres y revisa. |
| Migraciones de Ventas | Las dos primeras con `finished_at`; ninguna fila de la tercera. | Revisa el estado antes de seguir (paso 4). |

**Paso 2:** volcado manual obligatorio, igual que antes. El plan sigue siendo Free.

**Paso 3:** `migrate status` debe mostrar **exactamente una** pendiente, `20261124210000_sale_partial_returns_and_movement_roles`. Tras `migrate deploy`, repite la consulta de objetos: ahora debe listar 6 (CHECK, índice, dos funciones y dos triggers).

**Paso 4, si falla:** la migración es una sola transacción y no deja cambios parciales. La única causa esperable es una fila de movimientos que incumpla la regla de rol frente a tipo, o un objeto con el mismo nombre. Ninguna de las dos se corrige por SQL: `migrate resolve --rolled-back 20261124210000_sale_partial_returns_and_movement_roles` y escala. No publiques el código hasta resolverlo.

**Paso 5:** `git switch main`, `git merge --ff-only f0d-sales-ui` y `git push origin main`.

**Paso 6:** Render primero (*Live* para el SHA nuevo, logs sin errores) y **después** Vercel. Este bloque sí cambia el frontend: debe aparecer un deployment *Ready* para el mismo SHA, asignado al dominio de producción.

**Paso 7, prueba de humo por la interfaz**, en la cuenta de prueba (ventana privada, ver 7.0). Usa el artículo `HUMO-2611` con al menos 3 unidades y ficha comercial; si hace falta, regístrale una entrada en Inventario. Anota su stock inicial (S).

1. **Navegación.** En la cabecera aparece «Ventas», junto a Inventario y Cuenta. Al abrirla se ve el aviso «Los totales no indican pagos recibidos.» y el listado.
2. **Borrador.** Pulsa «Crear borrador de venta», sin cliente. Se abre «Editar borrador».
   - En «Buscar artículo del inventario» escribe `HUMO` y pulsa «Buscar artículos». Debe mostrar precio, stock y, si buscas un artículo sin ficha, el aviso «Sin ficha comercial».
   - Pulsa «Añadir PRUEBA HUMO VENTAS 2026-11», pon cantidad 2 y pulsa «Guardar borrador».
   - Esperado: «Borrador guardado» y los totales del servidor con formato `$ 2.000` (precio 1000).
3. **Confirmar y entregar.** Pulsa «Confirmar y entregar» y acepta en el diálogo. Esperado: estado **Entregada**, fechas de confirmación y entrega, y stock S − 2 en Inventario.
4. **Sin cancelación.** En la venta entregada no aparece «Cancelar venta».
5. **Devolución parcial.** En «Registrar devolución» pon 1 en Revendibles y el motivo «Humo parcial 1», pulsa «Registrar devolución» y acepta.
   - Esperado: estado **Devuelta parcialmente**, la línea muestra «Vendida 2 · Devuelta 1 · Pendiente 1», el historial tiene «Devolución 1» y el stock queda en S − 1.
6. **Tope del formulario.** Escribe 2 en Revendibles y pulsa «Registrar devolución». Esperado: el aviso «como máximo 1 pendiente», sin diálogo ni envío.
7. **Devolución del resto.** Pon 1 en Dañadas (0 en Revendibles) y el motivo «Humo parcial 2», y registra. Esperado: estado **Devuelta**, «Esta venta es de solo lectura», dos devoluciones en el historial y stock S − 1 (lo dañado no vuelve al inventario).
8. **Cancelar una confirmada.** Crea otro borrador con 1 unidad, guárdalo, pulsa «Confirmar» y acepta: estado **Confirmada** y stock S − 2.
   - Pulsa «Cancelar venta»: el botón «Sí, cancelar la venta» sigue deshabilitado hasta escribir un motivo.
   - Escribe «Humo cancelación» y confirma. Esperado: **Cancelada**, solo lectura y stock S − 1.
9. **Listado.** Filtra por «Devuelta» y por «Cancelada»: cada filtro muestra su venta con la etiqueta y el total en COP. Pulsar una venta abre su detalle.
10. **Móvil.** Con el navegador en 390 px de ancho, o desde el teléfono, el listado y el detalle se leen sin desplazamiento horizontal.

Hay un movimiento por cada paso con efecto (confirmación, devolución revendible y cancelación) y ninguno en los pasos rechazados. Al terminar, el stock del artículo es S − 1, por la unidad dañada. Si un paso falla, anota el mensaje que muestra el panel (no incluye datos personales) y **no reviertas el esquema**.

**Paso 8:** anota también los IDs que mostró `Sale_cancelled_after_delivery` y el resultado de la prueba de humo por la interfaz.
