# Despliegue de I-12

I-12 arregla dos cosas de Inventario: una variante ya no puede ser compatible con su propio modelo, y llega «Quitar variante», que borra, corrige el alta y archiva, o archiva una variante según su historial. Diseño: [contrato, 9.21](inventory-v2-contract.md#921-i-12-arreglos-de-inventario-compatibilidad-con-el-propio-modelo-y-quitar-variantes).

| Rama | Migración | Estado |
| --- | --- | --- |
| `i-12` | `20261219100000_inventory_item_archive` | **Aplicada en producción** por el dueño con este runbook el 18/12/2026 (`migrate status` limpio) y publicada en `main` (avance rápido y push autorizados por el dueño) |

## Runbook

Preparado el 18 de diciembre de 2026 para que el responsable aplique en producción la migración de I-12 y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261219100000_inventory_item_archive` | Una transacción con `lock_timeout` de 5 s. Añade 2 columnas nulas a `inventory_items` (`"archivedAt"` y `"archivedById"`) y la regla `inventory_items_archived_check` (las dos van juntas). Sin índices ni llaves foráneas. No cambia ni borra ninguna fila: toda variante queda activa. |
| API (`i-12`) | Rechazo de la compatibilidad con el propio modelo; vista previa, «Quitar» y «Reactivar» una variante; las archivadas quedan fuera de listas, búsqueda, cifras, tienda, Vender, Excel, Compatibilidades por modelo y Servicio técnico. |
| Panel (`i-12`) | El aviso del propio modelo y su acción en bloque; el botón «Quitar variante» en la Ficha, que explica qué hará antes de confirmar; y «Variantes quitadas (N)» con «Reactivar» en la pestaña Variantes. |

**Regla de «Quitar variante»** (decisión del dueño, 18/12/2026):

| La variante | Qué se hace |
| --- | --- |
| Nunca tuvo movimientos y nada la usa. | Se borra. |
| Su único movimiento es el alta inicial, sin ventas, pedidos, órdenes ni IMEI. | En una sola operación, un ajuste a 0 con el motivo «Corrección de alta» y se archiva. El alta no se borra. |
| Cualquier otro historial. | Se archiva solo con todas sus existencias en 0. |
| Es la única variante activa del producto. | No se quita. |

Una variante sin movimientos pero con compatibilidades registradas se archiva en lugar de borrarse: el historial de compatibilidades no se puede borrar ([contrato, 9.21](inventory-v2-contract.md#quitar-una-variante-migración-20261219100000_inventory_item_archive)).

**Requisito:** F4-6 (`20261218100000_service_products_colleague`) aplicada (consulta 3) y `main` en `9b2b064` o posterior.

**Variables de Render:** ninguna nueva.

**Ensayos locales (18/12/2026, PostgreSQL 17 desechable):**

- `test:i-12-migration-postgres`, 3 comprobaciones. Ejecuta la consulta previa de este runbook antes y después de migrar, compara la huella, aplica la migración dos veces (la segunda no hace nada) y comprueba la regla de la base.
- `test:variant-removal-postgres`, 8 comprobaciones por HTTP: las tres acciones, los bloqueos, la vista previa que cambia, la idempotencia, reactivar, y que una archivada no aparezca ni se pueda usar en ningún lado.
- `test:own-model-postgres`, 6 comprobaciones (primera parte, sin migración).
- `test:variant-removal-browser`, 5 recorridos a 1440 y 375 px: borrar, corregir y archivar, con existencias, variantes quitadas y la última variante.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 9b2b064 <carpeta nueva>`): 48 de sus 51 suites pasan en la primera vuelta. `test:scheduled-postgres` ya fallaba antes (T-3). Las otras dos fallaron por el ensayo, no por la API, y pasan al corregirlo: `test:migrate-photos-postgres` necesita `catalog-generator` enlazado (usa su `sharp`), y `test:c-2-migration-postgres` comparaba también las columnas nuevas y vacías de `inventory_items` (corregido también en la rama).
- Todas las suites de la rama: 53 de las 54 de PostgreSQL pasan; falla solo `test:scheduled-postgres` (T-3). Pasan los 30 recorridos de navegador, las 502 pruebas unitarias de la API, las del panel, `lint` (0 errores), los tipos y las dos compilaciones. La API no tiene scripts `lint` ni `typecheck`: se usó `npx tsc --noEmit`.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-i-12-preflight.sql`](sql/verify-i-12-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 5 antes de migrar:** sus columnas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó I-12 o creó objetos a mano. **Detente** y avisa. |
| 2. Huella de cifras | Informativo: anótala. | — |
| 3. Registro de Prisma | F4-6 con `aplicada = true` y `revertida = false`; ninguna fila de I-12. | Sin F4-6: detente. Con una fila de I-12: alguien la aplicó o la intentó (paso 4). |
| 4. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

**Elige un momento sin ventas.** La migración bloquea por un instante la tabla de variantes. Una venta o un movimiento que coincida espera unos instantes.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `i-12` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261219100000_inventory_item_archive`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 3 filas: 2 columnas y 1 regla. |
| 2 | Lo mismo que antes, si nadie trabajó entre medias. |
| 3 | F4-6 e I-12 con `aplicada = true` y `revertida = false`. |
| 5 | 0 en las dos columnas. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera del bloqueo de `inventory_items` (consulta 4). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas y la 2 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261219100000_inventory_item_archive
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `i-12` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `i-12` falla en Inventario, Vender, la tienda e Inicio, porque lee las columnas nuevas.

**Espera a que Render y Vercel terminen antes de quitar la primera variante.**

### 6. Comprobar el despliegue

Hazlo **antes de quitar la primera variante**: después, volver atrás cuesta más (paso 7).

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **Panel, solo mirar:** Inicio, Inventario, Vender y la tienda pública abren con las mismas cifras. La Ficha de una variante muestra «Quitar variante»; ábrelo y **cancela**: explica qué haría sin hacer nada.
4. **SQL Editor** (solo lectura): consulta 2, la misma huella si no hubo actividad; consulta 5, 0 en las dos columnas.

### 7. Volver atrás

- **Solo el código:** `9b2b064` funciona con la migración aplicada (ensayado), **mientras no se haya quitado ninguna variante**. Esa versión no lee las columnas nuevas: una variante archivada volvería a aparecer como activa en Inventario, Vender y la tienda, normalmente con sus existencias en 0. Las que se borraron no vuelven. Comprueba antes que la consulta 5 da 0 en `archivadas`. Si no, reactiva esas variantes en su ficha o no vuelvas atrás y corrígelo con una versión nueva.
- **La migración:** no hace falta revertirla. Si hubiera que quitarla, se necesita una migración nueva. No se borra a mano.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior (`9b2b064`) | Funciona igual que antes (ensayado): no lee ni escribe las columnas nuevas. |
| API nueva sin la migración | **No debe pasar:** fallan Inventario, Vender, la tienda e Inicio. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. No ofrece «Quitar variante» y no ve las archivadas. Si una venta o un movimiento usa una archivada, la API responde 409 `VARIANT_ARCHIVED`; Ventas y la conversión de pedidos muestran el mensaje genérico. Solo pasa si alguien ya quitó variantes con el panel nuevo. |
| Panel nuevo + API anterior | Funciona. La ficha no trae `archivedVariants`, así que no muestra «Quitar variante» ni «Variantes quitadas». |
