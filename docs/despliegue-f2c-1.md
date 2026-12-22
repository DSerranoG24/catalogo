# Despliegue de F2c-1

F2c-1 crea en la base el esquema de Compras y proveedores, y lo incluye desde el primer día en la limpieza del cierre de cuenta y en la huella de la copia de seguridad. No hay rutas ni pantallas de Compras todavía: nadie puede registrar una compra hasta F2c-2. Diseño: [contrato de Compras](purchases-contract.md), sección 15. Privacidad: [diagnóstico S-1, 11](s-1-diagnostico.md#11-s-3-limpieza-de-privacidad-al-cerrar-y-anonimizar-cliente-implementada-rama-s-3).

| Rama | Migración | Estado |
| --- | --- | --- |
| En `main` por avance rápido de `f2c-1` (incluye F2c-0), autorizado por el dueño el 22/12/2026 | `20261222100000_purchases` | **Aplicada en producción por el dueño y publicada** (22/12/2026) |

**Verificación del dueño (22/12/2026):** copia verificada, `migrate status` limpio y la consulta previa correcta. Aceptó el nombre anonimizado `ANON-<id>` del proveedor y los demás detalles del esquema ([contrato, 15](purchases-contract.md#15-f2c-1-el-esquema)).

## Runbook

Preparado el 22 de diciembre de 2026 para que el responsable aplique en producción la migración de F2c-1 y después publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261222100000_purchases` | Una transacción con `lock_timeout` de 5 s. Añade 9 tablas vacías (`suppliers`, `supplier_items`, `purchases`, `purchase_lines`, `purchase_line_units`, `supplier_opening_debts`, `supplier_payments`, `supplier_payment_allocations` y `purchase_operations`), 2 enums, 13 funciones, 28 triggers, 2 reglas y 4 columnas nulas en `inventory_movements` (`"unitCost"`, `"costTotal"`, `"purchaseId"` y `"purchaseLineId"`). Recrea 4 CHECK y 3 funciones: aceptan valores nuevos y conservan lo que ya aceptaban. No cambia ni borra ninguna fila. |
| API (`f2c-1`) | El cierre de cuenta anonimiza también proveedores, compras, abonos y deudas iniciales con proveedores, y borra sus recibos. Nada más: no hay rutas nuevas. |
| Panel (`f2c-1`) | Sin cambios. |
| Copia de seguridad (B-1, en el equipo del dueño) | La huella añade «Compras», «Total comprado» y «Deuda con proveedores». Las copias anteriores se siguen verificando: las cifras que no tenían no se comparan. |
| `Agents.md` y contrato de pagos | El orden de bloqueo incluye proveedor → compra → deuda inicial con un proveedor, entre la orden de servicio y los gastos. |

**Decisiones del dueño que aplica la base** (22/12/2026): 1A, una compra solo se anula si lo comprado sigue en existencias (la salida de la anulación debe igualar la entrada, unidad por unidad y peso por peso). 2A y 3A no cambian nada en F2c-1: el promedio lo calcula la API desde F2c-2, y el costo propio de cada celular en Ventas va al final de F2c.

**Requisito:** I-12 (`20261219100000_inventory_item_archive`) aplicada (consulta 5) y `main` en `bc8bd23` o posterior.

**Variables de Render:** ninguna.

**Ensayos locales (22/12/2026, con la versión final de la migración, PostgreSQL 17 desechable):** ver [Ensayos](#ensayos-locales) al final.

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-f2c-1-preflight.sql`](sql/verify-f2c-1-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas, sumas y nombres de objetos. Ejecuta cada `SELECT` por separado. **No ejecutes la 7 antes de migrar:** sus tablas no existen y falla.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Objetos nuevos | 0 filas. | Con filas: alguien intentó F2c-1 o creó objetos a mano. **Detente** y avisa. |
| 2. Reglas que se amplían | 7 filas con `con_f2c_1 = false`. | Menos de 7: alguien tocó el esquema a mano. **Detente** y avisa. |
| 3. Filas que se vuelven a revisar | Informativo: anota las cifras. | — |
| 4. Huella de cifras | Informativo: anótala. | — |
| 5. Registro de Prisma | I-12 con `aplicada = true` y `revertida = false`; ninguna fila de F2c-1. | Sin I-12: detente. Con una fila de F2c-1: alguien la aplicó o la intentó (paso 4). |
| 6. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

### 3. Aplicar la migración

Hazlo con poca actividad: mientras corre, las escrituras de inventario y de equipos con IMEI esperan.

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `f2c-1` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261222100000_purchases`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 58 filas: 4 columnas, 2 enums, 13 funciones, 2 reglas, 9 tablas y 28 triggers. |
| 2 | 7 filas, todas con `con_f2c_1 = true`. |
| 3 y 4 | Lo mismo que antes, si nadie vendió, cobró ni movió inventario entre medias. |
| 5 | I-12 y F2c-1 con `aplicada = true` y `revertida = false`. |
| 7 | Todo en 0. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 6). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 da 0 filas, la 2 da 7 con `false` y la 4 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261222100000_purchases
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `f2c-1` en `main` (avance rápido; lleva también el contrato de F2c-0) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** Sin ella, la API de `f2c-1` falla al leer los movimientos del inventario (columnas nuevas) y en el trabajo de cierre de cuenta (tablas nuevas). La API publicada (`bc8bd23`) sí funciona con la migración aplicada (Ensayos).

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura): consulta 4, la misma huella si no hubo actividad; consulta 7, todo en 0.
4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - Inventario abre y muestra las mismas referencias, existencias y movimientos.
   - Haz una entrada manual de 1 unidad y después una salida: el stock sube y baja.
   - Crea una venta con un producto y confírmala: el stock baja.
5. **Copia de seguridad (B-1):** con el código de `f2c-1` en tu equipo, `respaldar` y `verificar` como siempre. La huella nueva muestra «Compras: 0», «Total comprado: 0» y «Deuda con proveedores: 0». `verificar` de una copia anterior sigue diciendo que está bien.

### 7. Volver atrás

- **Solo el código:** publica en `main` el SHA anterior (`bc8bd23`, o el que estuviera publicado). Funciona con la migración aplicada. Es válido mientras no existan compras ni proveedores: la limpieza de privacidad de esa versión no los conoce. Desde F2c-2 ya no se podrá volver a ella sin revisar esto.
- **La migración:** no hace falta revertirla; las tablas quedan vacías y sin uso. Si hubiera que quitarla, se necesita una migración nueva. No se borra a mano.

## Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (ensayado). Nadie puede crear compras. |
| API nueva sin la migración | **No debe pasar:** fallan el inventario y el cierre de cuenta. Por eso la migración va antes del push. |
| API nueva + panel anterior, o al revés | Funciona: el panel no cambia. |

**Otros riesgos:**

- **Bloqueo breve.** Los 4 CHECK recreados y las 2 reglas nuevas revisan todas las filas de movimientos y de eventos de equipos. La consulta 3 dice cuántas son.
- **Una compra cambiará la versión de la ficha comercial** (desde F2c-2). Una venta en borrador armada antes con esa variante se confirma con «El precio cambió» y hay que recargarla, como hoy con «Editar costo». Contrato, sección 8.

## Ensayos locales

22/12/2026, con la versión final de la migración, en un clúster desechable de PostgreSQL 17 (nunca el PostgreSQL del equipo ni producción):

- `test:f2c-1-migration-postgres`, 18 comprobaciones. Ejecuta la consulta previa de este runbook antes y después de migrar, sobre lo que deja la API publicada; comprueba que nada de lo anterior cambia, que un segundo `migrate deploy` no hace nada, y cada regla de las tablas nuevas con sus casos inválidos (contrato, sección 15): el promedio, el reparto del flete, 3 celulares por 1.000.000 (333.333, 333.333 y 333.334), la anulación, los abonos y sus reversos, la deuda inicial, 12 compras a la vez de la misma variante (780 ms) y una compra de 200 líneas (0,5 s).
- `test:s-3-migration-postgres`, 53 comprobaciones, ahora con proveedores, compras, abonos y deudas iniciales sembrados: el cierre de cuenta no deja ningún dato del proveedor.
- `test:account-lock-postgres`: nueva etapa con dos compras, una venta, un movimiento y el cierre de cuenta a la vez, 8 rondas (el cierre antes y entre medias): sin 40P01, sin números repetidos y el libro cuadra.
- `test:backup-postgres`: la huella cuenta las compras sembradas (2, 47.000 comprado y 32.000 de deuda). `node --test scripts/respaldo/respaldo.test.mjs`: una huella anterior a F2c-1 se sigue verificando.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- bc8bd23 <carpeta nueva>`): 53 de sus 55 suites pasan en la primera vuelta. Las otras dos fallaron por el ensayo, no por la API, y pasan al corregirlo: `test:migrate-photos-postgres` necesita `catalog-generator` enlazado (usa su `sharp`), como en I-12; `test:backup-postgres` necesita `scripts/respaldo` del mismo commit y que la carpeta sea un repositorio de git (comprueba que `configurar` rechace una carpeta dentro de git).
- Todas las suites de `f2c-1`: 57 de 57. `test:store-inventory-postgres` falló una vez porque el texto «770» apareció por casualidad en la respuesta de la tienda, y pasó 3 veces seguidas al repetirla; la tienda no lee nada de Compras. `test:scheduled-postgres` (T-3) pasó.
- API: `npm test` (531) y `build`. Panel, sin cambios: `lint` (0 errores), `test` y `build`.
