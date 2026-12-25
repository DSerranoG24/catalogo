# Despliegue de F4-8

F4-8 cambia los comprobantes separados de Servicio técnico por **un solo informe en PDF por orden** y agrega el **valor estimado**. Diseño: [contrato de Servicio técnico, 24](service-contract.md#24-f4-8-un-solo-informe-por-orden-y-valor-estimado).

| Rama | Migración | Estado |
| --- | --- | --- |
| `f4-8`, desde `main` en `2f12d47` | Una: `20261228100000_service_estimates` | **Aplicada por el dueño y publicada** en `main` (`8fb232c`) el 24/12/2026 |

## Runbook

Preparado el 24 de diciembre de 2026. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

- **Migración `20261228100000_service_estimates`:** la tabla `service_order_estimates`, vacía; la columna `pickupName`, vacía, en `service_orders`; una función con sus disparadores; y la regla de privacidad ampliada con los textos nuevos. Es una sola transacción: un corte la deja entera sin aplicar.
- **Ninguna fila existente cambia.**
- **API y panel (`f4-8`):** el informe, el valor estimado y quién recoge.

**Requisito:** la migración de A-1c aplicada (consulta 4) y `main` en `2f12d47`.

**Variables de Render y Vercel:** ninguna.

**Cuándo:** en una hora quieta. No hace falta apagar la app. Si alguien trabaja justo entonces, la migración espera un hueco hasta 20 segundos.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f4-8-preflight.sql`](sql/verify-f4-8-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Solo muestra cuentas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 6 antes de migrar:** su tabla no existe y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien la intentó o creó objetos a mano. **Detente** y avisa. |
| 2. Requisitos | `tablas = 3`, `autores = 46`, `regla_privacidad = true`, `con_f4_8 = false`, `sin_validar = 0`. | Otra cuenta: producción no es como la base ensayada. **Detente** y avisa. |
| 3. Huella | **Anótala completa.** | — |
| 4. Registro de Prisma | A-1c con `aplicada = true` y `revertida = false`; ninguna fila de F4-8. | Con una fila de F4-8: alguien la aplicó o la intentó (paso 4). |
| 5. Transacciones de más de un minuto | 0 filas. | Espera a que terminen. |

### 2. Respaldo: copia obligatoria

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra. La copia diaria ([respaldo](respaldo.md)) no lo reemplaza, pero comprueba que la última verificación salió bien.

### 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

**Antes de nada, comprueba que la rama activa es `f4-8`:**

```powershell
git branch --show-current
```

Desde otra rama, `migrate status` dice que todo está al día, porque esa rama no conoce la migración, y no se aplica nada.

**Usa la conexión directa.** Si tu red no la alcanza (es IPv6), sirve el *Session pooler*, puerto 5432. **Nunca el puerto 6543.** Evita wifi inestable y VPN.

En la misma PowerShell dedicada, dentro de `catalog-api` y con `$env:DATABASE_URL` cargada según 2.2:

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261228100000_service_estimates`. Si hay otra, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 8 filas: 1 columna, 4 disparadores, 1 función, 1 regla y 1 tabla. |
| 2 | `autores = 47` y `con_f4_8 = true`; lo demás, igual. |
| 3 | **Idéntica a la que anotaste**, salvo lo que se haya trabajado entre medias. |
| 4 | A-1c y F4-8 con `aplicada = true` y `revertida = false`. |
| 6 | Todo en 0. Crece cuando se publica el código. |

**Data API de Supabase:** la app no la usa. Comprueba en Settings → API que esté desactivada, o que `service_order_estimates` tenga RLS activado igual que tus demás tablas. Las migraciones de este repositorio no activan RLS. La tabla guarda montos y dos textos escritos por el negocio (nota y motivo).

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

Es una transacción: si falla, **no deja nada a medias**. La app publicada sigue funcionando, así que no hay prisa.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. **El mensaje de Prisma puede confundir:** «current transaction is aborted» no es la causa, es la consecuencia. La causa está en los logs de Postgres de Supabase:

   | En los logs | Qué pasó | Qué hacer |
   | --- | --- | --- |
   | `F48_TABLAS_OCUPADAS` | Durante unos 20 segundos no hubo ni un hueco. Se rindió antes que frenar a nadie. | Espera a una hora más quieta, mira la consulta 5 y reintenta. |
   | `lock timeout` o `statement timeout` | Una transacción larga | Igual |
   | La conexión se cerró | Red o pooler | Comprueba la conexión y reintenta |
   | Otra cosa (`violates`, `already exists`) | La base no es como se esperaba | **No reintentes.** Avisa. |

3. Repite las consultas 1, 3 y 4: 0 filas en la 1 y la misma huella en la 3.
4. Márcala como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261228100000_service_estimates
   ```

5. Repite el paso 3. Si vuelve a fallar por la misma causa, para y avisa. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f4-8` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f4-8` falla en todo Servicio técnico, también en «Servicio rápido» de Vender. La API publicada (`2f12d47`) sí funciona con la migración aplicada (Ensayos), también durante días.

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **En tu cuenta:** abre una orden que ya tenías, abierta o entregada, y pulsa «Informe de la orden». Las cifras de la orden son las de siempre.
4. **En la cuenta de prueba** (ventana privada): recibe un equipo con valor estimado, cámbialo con un motivo, y entrégalo por más. Debe pedir «El cliente aprobó el nuevo valor». Mira el informe al recibir, listo y entregado.
5. **En tu celular:** «Compartir» con WhatsApp. No se pudo ensayar en un teléfono real.
6. **Copia de seguridad:** ejecuta `respaldar` y `verificar`.

### 7. Volver atrás

- **Solo el código (lo normal):** publica en `main` el SHA anterior (`2f12d47`). Funciona con la migración aplicada. Los estimados quedan guardados, sin verse. No hay que tocar la base.
- **La base**, solo si ella misma diera un problema: con volcado reciente y **el código ya en `2f12d47`**, pega [`docs/sql/f4-8-vuelta.sql`](sql/f4-8-vuelta.sql) en el SQL Editor. Es una transacción. **Se pierden los valores estimados y quién recogió cada equipo**; ningún otro dato cambia. La marca como revertida, así que se puede volver a aplicar con el paso 3.
- Para volver atrás la base de A-1c o de A-1a, vuelve atrás **antes** la de F4-8.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). |
| API nueva sin la migración | **No debe pasar:** falla Servicio técnico. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. Sus dos botones de comprobante descargan el informe nuevo. Si una orden ya tiene estimado y se entrega por más, recibe el aviso de confirmar: se recarga la página. |
| Panel nuevo + API anterior | Funciona. No muestra el estimado ni quién recoge, y el informe dice «Esto se está publicando» (ensayado). |

- **Bloqueo breve** de las órdenes de servicio, los negocios y sus miembros: durante ese instante esperan las peticiones que escriben.
- **La red de Supabase no se ha probado.** Prisma envía la migración en un solo mensaje, así que no debería notarse.

## Ensayos locales

24/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción).

| Prueba | Resultado |
|---|---|
| Sin tráfico, datos como producción (3 veces) | 1,6 a 1,8 s con el arranque de Prisma. La migración, unos 0,03 s |
| Sin tráfico, cien veces los datos | 1,7 s; la migración, 0,05 s |
| Con tres cajas vendiendo cada medio segundo, sobre la API publicada (4 veces) | 1,5 a 1,9 s, con hasta 0,15 s de migración contando la espera. **Ninguna petición con error**; la respuesta más lenta mientras migraba, 0,06 s |
| Con tres cajas **sin ninguna pausa** (4 veces) | 2,0 a 2,2 s. El único rechazo fue `STOCK_INSUFFICIENT`: la prueba agota las existencias que sembró |
| Conexión cortada mientras espera (3 veces, con una tabla distinta ocupada) | No queda nada. Prisma dice `P3009`, se marca como revertida y el reintento termina en 1,6 a 1,7 s, con la misma huella |

**Pruebas:**

- `test:f4-8-migration-postgres` (8 comprobaciones): la consulta previa de este runbook antes y después; la conexión cortada y el reintento; ninguna fila de las 82 tablas se reescribe; volver atrás y aplicar otra vez; y las reglas de la tabla nueva.
- `test:service-estimates-postgres` (7 comprobaciones por HTTP): estimado al recibir y después, cambio sin motivo rechazado, historial con autor, confirmación al entregar, otra cuenta, el informe en sus etapas y el cobro igual que antes.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 2f12d47 <carpeta nueva>`): de sus 73 suites, 56 a la primera con seis a la vez; 15 al repetirlas con menos carga (`a-1a-migration`, ya adaptada para volver atrás antes F4-8). `inventory-import`, a solas. La restante, `business-members`, falla solo porque cuenta 47 columnas de autor y la base ya tiene 48: es la cuenta de la prueba vieja, no la API.

Todas las suites de `f4-8`: PostgreSQL 75 de 75 (`expenses`, `services`, `c-2-migration`, `c-7b-migration` y `simple-compatibilities` fallaron con seis a la vez y pasaron al repetirlas con menos carga; `f4-1-migration`, tras adaptarla; `inventory-import`, aparte, como siempre); navegador 41 de 41 a la primera (17 con la API real y 24 con API simulada o compilada), sin archivos nuevos en Descargas; 570 unitarias de la API y su `build` (no tiene scripts `lint` ni `typecheck`; `build` es `tsc`); y `lint` (0 errores, 4 advertencias de siempre), `test` y `build` del panel.

**Sin probar:** la red y el pooler de Supabase, y «Compartir» en un teléfono real.

