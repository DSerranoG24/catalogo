# Despliegue de F2c-8

F2c-8 cuenta como pérdida lo que un proveedor no reconoce de una devolución y las bajas de inventario, y libera el IMEI de un equipo devuelto. Diseño: [contrato de Compras, 24](purchases-contract.md#24-f2c-8-pérdida-por-devolución-e-imei-de-un-equipo-devuelto).

| Rama | Migración | Estado |
| --- | --- | --- |
| `f2c-8`, con `main` en `05bd230` integrada | Una: `20261229100000_release_returned_identity` | **Sin aplicar y sin publicar** |

## Runbook

Preparado el 24 de diciembre de 2026. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261229100000_release_returned_identity` | Reemplaza **una función** (`inventory_unit_guard`), con `lock_timeout` de 5 s. Sin tablas, columnas ni índices. **No toca ninguna fila** y no bloquea las tablas. |
| API (`f2c-8`) | La pérdida por devolución y las bajas de inventario en la utilidad; el IMEI devuelto se puede volver a registrar; revertir esa devolución después se rechaza. |
| Panel (`f2c-8`) | Las líneas «Pérdida en devoluciones al proveedor» y «Pérdida por bajas de inventario» en el desglose y el aviso al buscar un IMEI devuelto. |

**Requisito:** F2c-5b, F2c-7 y F4-8 aplicadas, y `main` en `05bd230` (T-3).

**Variables de Render:** ninguna.

**Lo que vas a notar:** si alguna devolución pasada se reconoció por menos de su costo, la utilidad de ese día baja al publicar. Lo mismo con las bajas de inventario de antes. La consulta 4 dice cuánto en total, de todas las cuentas: `no_reconocido` y `bajas_a_costo`. Lo segundo es un máximo: lo que un cliente devolvió dañado no vuelve a restar.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f2c-8-preflight.sql`](sql/verify-f2c-8-preflight.sql) y ejecuta cada `SELECT` por separado. Es `READ ONLY` y no muestra ningún IMEI ni datos de nadie.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Regla de los equipos | `con_f2c_5b = true`, `con_f2c_8 = false` | **Detente** y avisa. |
| 2. Equipos | Informativo | — |
| 3. Identidades repetidas | 0 en las cuatro | **Detente** y avisa. |
| 4. Huella de cifras | Anótala | — |
| 5. Registro de Prisma | F2c-5b, F2c-7 y F4-8 con `aplicada = true` y `revertida = false`; ninguna de F2c-8 | Detente. |
| 6. Transacciones de más de un minuto | Idealmente 0 filas | Espera un momento más quieto. |

### 2. Respaldo: copia obligatoria

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

**Antes de nada, comprueba que la rama activa es `f2c-8`:**

```powershell
git branch --show-current
```

Desde otra rama, `migrate status` dice que todo está al día, porque esa rama no conoce la migración, y no se aplica nada.

**Usa la conexión directa.** Si tu red no la alcanza (es IPv6), sirve el *Session pooler*, puerto 5432. **Nunca el puerto 6543.** Evita wifi inestable y VPN.

En la misma PowerShell dedicada, dentro de `catalog-api` y con `$env:DATABASE_URL` cargada según 2.2:

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261229100000_release_returned_identity`. Si hay otra, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | `con_f2c_8 = true` |
| 2, 3 y 4 | Lo mismo que antes, salvo lo que se haya trabajado entre medias |
| 5 | Las cuatro con `aplicada = true` y `revertida = false` |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

Es una transacción: si falla, **no deja nada a medias**, y la app publicada sigue funcionando.

1. Un nuevo intento muestra `P3009`: no reintentes a ciegas. La causa está en los logs de Postgres de Supabase.
2. Confirma que la consulta 1 sigue como antes y que la huella (4) es la misma.
3. Márcala como revertida y repite el paso 3:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261229100000_release_returned_identity
   ```

4. Si vuelve a fallar, para y avisa.

### 5. Publicar el código

Solo después del paso 3 y con autorización del dueño, publica `f2c-8` en `main` y empuja. Render y Vercel despliegan a la vez. **La migración va primero.**

### 6. Comprobar el despliegue

1. **Render:** deploy *Live* del SHA publicado, sin errores de Prisma al arrancar, y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* del mismo SHA.
3. **En la cuenta de prueba**, nunca en la real:
   - Compra un celular con IMEI y devuélvelo reconociendo menos de su costo.
   - En Inicio, toca «Utilidad hoy»: la diferencia sale en «Pérdida en devoluciones al proveedor».
   - Marca como averiada una unidad con costo y dala de baja: su costo sale en «Pérdida por bajas de inventario» y baja la utilidad de hoy.
   - Busca el IMEI: dice en qué devolución salió y que se puede volver a registrar.
   - Regístralo en otra compra: entra. Intenta revertir la devolución: lo rechaza y explica por qué.
4. **SQL Editor:** la consulta 3 sigue en 0 en las cuatro.

### 7. Volver atrás

- **Solo el código:** publica `05bd230`, o el SHA que estuviera publicado. Funciona con la migración aplicada. La utilidad deja de restar las dos pérdidas y el IMEI devuelto vuelve a rechazarse.
- **La migración:** no hace falta revertirla. Si la base diera un problema, [`f2c-8-vuelta.sql`](sql/f2c-8-vuelta.sql) deja la función como estaba. Los equipos ya registrados otra vez se quedan.

Los riesgos del despliegue simultáneo están en el [contrato, 24.3](purchases-contract.md#243-compatibilidad).

## Ensayos locales

24/12/2026, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción):

- `test:f2c-8-migration-postgres`, 6 comprobaciones: la consulta previa antes y después de migrar; ninguna fila cambia ni se reescribe; un segundo `migrate deploy` no hace nada; un equipo devuelto antes de la migración también se libera; y la vuelta atrás deja la función como en F2c-5b, letra por letra.
- `test:supplier-returns-postgres`, 20 comprobaciones, dos nuevas: la pérdida en la utilidad del día (bruta y neta) y el IMEI registrado otra vez.
- Las otras 16 suites afectadas pasan: compras, anulaciones, unidades con IMEI, Inicio, servicio, copia de seguridad, privacidad, aislamiento y miembros. `a-1a-migration` se adaptó: vuelve atrás F2c-8 antes que A-1a.
- **La API publicada (`8fb232c`) con la migración aplicada:** 74 de sus 75 suites pasan (`npm run rehearse:previous-api -- 8fb232c`). Ocho hubo que repetirlas sin carga, por fallos de las pruebas que ya corrige T-3. La que no pasa es `a-1a-migration`: la prueba publicada compara la función con la de antes, y el cambio es justo ese.
- En el navegador, con el panel de la rama: `supplier-returns`, `release-imei`, `dashboard`, `units` e `inventory`.
- 571 pruebas unitarias.

26/12/2026, con T-3 (`05bd230`) integrada y las bajas de inventario en la utilidad:

- 75 de 75 suites de PostgreSQL, seis a la vez, a la primera; 559 unitarias; `lint` y `typecheck` de la API; `lint`, `test` y `build` del panel.
- Navegador: 17 de 17 con la API real y 24 de 24 simuladas.
- **La API publicada (`05bd230`) con la migración aplicada:** 73 de sus 74 suites, sin repetir ninguna. La que no pasa es otra vez `a-1a-migration`, y la única diferencia es la función `inventory_unit_guard`.
- El resumen de Inicio, con 200.000 ventas y 100.000 movimientos, tarda 0,13 s; con un rango de un año, 0,19 s.
