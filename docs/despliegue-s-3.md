# Despliegue de S-3

S-3 añade la limpieza de privacidad al cierre de cuenta y la acción «Anonimizar cliente». El diseño y las listas de columnas están en el [diagnóstico S-1, sección 11](s-1-diagnostico.md#11-s-3-limpieza-de-privacidad-al-cerrar-y-anonimizar-cliente-implementada-rama-s-3).

| Rama | Migración | Estado |
| --- | --- | --- |
| `s-3` sobre `main` (`5feee74`) | `20261211100000_privacy_cleanup` | Aplicada en producción por el dueño y publicada: `main` en `0cf14df` (11/12/2026). Verificada por el dueño: huella igual, cuentas cerradas en `COMPLETE` |

## Runbook

Preparado el 10 de diciembre de 2026 para que el responsable aplique en producción la migración de S-3 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6).

### Qué se despliega

| Parte | Cambio |
| --- | --- |
| Migración `20261211100000_privacy_cleanup` | Una transacción con `lock_timeout` de 5 s. Solo añade: la columna nula `customers."anonymizedAt"`, la tabla vacía `customer_privacy_events`, 16 funciones (`privacy_*`) y los triggers de clientes. Recrea 18 triggers de inmutabilidad **con el mismo cuerpo**: cada uno se separa por operación y el de UPDATE (o el nuevo `_delete`) lleva una condición `WHEN` que solo lo salta dentro de una operación de privacidad autorizada. No copia ni cambia datos, ni ninguna restricción `UNIQUE` o `CHECK`. |
| API (`s-3`) | El trabajo de cierre gana la fase de privacidad, por lotes de 200 filas por paso cada 30 s: borra los recibos y anonimiza los datos personales y el texto libre del vendedor (descripciones de gastos, motivos y notas). El IMEI anónimo salta los códigos que ya tenga otra unidad del dueño. Rutas nuevas `GET /api/customers/:id/anonymization` y `POST /api/customers/:id/anonymize`. Editar o reactivar un cliente anonimizado responde 409 `CUSTOMER_ANONYMIZED`. |
| Panel (`s-3`) | La pantalla de cierre dice qué se conserva y qué se borra o anonimiza. La ficha del cliente en Cartera tiene la sección «Anonimizar cliente». La página `/cuenta-cerrada` cambia de texto. |

**Requisito:** C-8b (`20261210200000_drop_legacy_catalog`) aplicada (consulta 6) y `main` en `5feee74` o después.

**Ensayos locales (10/12/2026, PostgreSQL 17 desechable):**
- `test:s-3-migration-postgres`, 49 comprobaciones:
  - Ejecuta la consulta previa de este runbook antes y después de la migración.
  - Para cada una de las 13 tablas con excepción de UPDATE y las 5 de recibos: sin ámbito, con otro ámbito, con un valor no anónimo o tocando un importe o un estado, el trigger rechaza como antes.
  - Siembra dos cuentas con todos los datos marcados (también recibos con el formato anterior a S-2) y las cierra: una ahora y otra «antes de S-3» (trabajo ya `COMPLETE`). El trabajo de cierre las limpia por lotes: 0 recibos, ningún dato marcado en ninguna tabla (tampoco los textos propios del vendedor), cifras idénticas a las de antes, otra cuenta intacta. Un lote cortado a la mitad no deja nada a medias, y repetir no cambia nada. Dos equipos de la cuenta llevan de antemano los códigos anónimos de otro (uno en la ranura 1 y otro en la ranura 2): la limpieza salta al siguiente código y termina, sin ningún código repetido.
  - «Anonimizar cliente»: pide ANONIMIZAR, se bloquea con saldo y con documentos abiertos, otro dueño recibe 404, es idempotente, deja un registro, no toca a otros clientes, conserva el IMEI y los textos propios del vendedor, y una venta nueva con el mismo teléfono crea otro cliente.
- **La API publicada con la migración aplicada** (`npm.cmd run rehearse:previous-api -- 5feee74 <carpeta nueva>`, URL local por la entrada estándar): extrae el código de `main` (`5feee74`), genera **su** cliente de Prisma desde su `schema.prisma` (sin `anonymizedAt`) y ejecuta **sus** 39 suites `test:*-postgres` con todas las migraciones, S-3 incluida. Pasan 37. Fallan `test:scheduled-postgres` (`FIGURES_SUMMARY`, el fallo ya conocido de T-3) y `test:c-8b-migration-postgres` de `main`, que exige que C-8b sea la última migración (en `s-3` ya no lo exige). Por eso la ventana entre migrar y publicar no rompe nada: ventas, pagos, abonos, garantías, gastos, inventario, tienda, pedidos y cierre de cuenta funcionan igual con el código publicado.
- Todas las suites `test:*-postgres` y `npm test`: ver [testing](testing.md).
- Panel: `verify-cartera-browser.mjs` (botón con y sin saldo, confirmación, API anterior) y `verify-order-privacy-browser.mjs` (pantalla de cierre).

### 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-s-3-preflight.sql`](sql/verify-s-3-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra datos de nadie, solo cuentas y sumas. Ejecuta cada `SELECT` por separado.

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Triggers que se recrean | 18 filas con `con_excepcion = false`. | Menos de 18: alguien tocó el esquema a mano. **Detente** y avisa. |
| 2. Objetos nuevos | 0 filas. | Con filas: alguien intentó S-3 (ver 4). |
| 3. IMEI o seriales con forma de código anónimo | Informativo: anota la cifra (esperado 0). | No bloquea: la limpieza salta un código que ya tenga otra unidad. Con más de 0, avisa para revisarlo después. |
| 4. Cuentas cerradas y lo que falta limpiarles | Informativo: anota las cifras. | — |
| 5. Huella de cifras | Informativo: anótala. | — |
| 6. Registro de Prisma | C-8b con `aplicada = true` y `revertida = false`; ninguna fila de S-3. | Sin C-8b: aplícala antes. Con una fila de S-3: alguien la aplicó o la intentó (paso 4). |
| 7. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

### 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra. La migración no cambia datos, pero la limpieza que llega con el código **sí** borra y anonimiza datos de las cuentas cerradas: el volcado es la única forma de recuperarlos si algo sale mal.

### 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `s-3` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261211100000_privacy_cleanup`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

Repite en el SQL Editor las consultas 1, 2, 3, 5 y 6:

| Consulta | Esperado después de migrar |
| --- | --- |
| 1 | 18 filas, todas con operaciones = `UPDATE`; `con_excepcion = true` en 13 y `false` en los 5 de recibos (`sale_money_operations_append_only`, `expense_operations_immutable`, `expense_events_immutable`, `compatibility_receipt_immutable`, `compatibility_event_immutable`), cuya excepción va en su compañero `_delete`. |
| 2 | 24 filas: la columna, la tabla, 16 funciones y 6 triggers. |
| 3 | 0. |
| 5 | La misma huella que antes. |
| 6 | C-8b y S-3 con `aplicada = true` y `revertida = false`. |

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

### 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales**.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. La causa más probable es una transacción larga que agotó los 5 s de espera de un bloqueo (consulta 7). El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 1 sigue dando 18 filas sin excepción, la 2 da 0 filas y la 5 la misma huella.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261211100000_privacy_cleanup
   ```

5. Con una transacción larga, espera y repite desde el paso 1. Si no encuentras la causa, no publiques el código. No crees ni borres objetos a mano.

### 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización del dueño, publica la rama `s-3` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

**La migración va primero.** La API de `s-3` lee `customers."anonymizedAt"`: sin la migración, la lectura de clientes falla. La API publicada (`5feee74`) funciona con la migración aplicada: la columna es nula y su cliente de Prisma no la conoce, no usa la tabla nueva, y fuera de una operación de privacidad los triggers se comportan igual. Está ensayado con su propio código y su propio cliente (Ensayos locales). Aun así, conviene que la ventana entre migrar y publicar sea corta.

### 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura), al cabo de unos minutos (la limpieza va en lotes cada 30 s, una cuenta por vuelta):

   | Consulta | Esperado |
   | --- | --- |
   | 4 | En cada cuenta cerrada, fase `COMPLETE` y todas las demás columnas en 0. Mientras no lo esté, repite más tarde: una cuenta grande tarda más (200 filas por paso y vuelta). |
   | 5 | La misma huella que antes, si nadie vendió, cobró ni registró gastos entre medias. |

4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - En Cartera, abre un cliente con saldo: la sección «Anonimizar cliente» aparece al final con el botón deshabilitado, el motivo y el saldo.
   - Crea un cliente de prueba sin saldo, abre su ficha, pulsa «Anonimizar cliente», escribe ANONIMIZAR y confirma: la ficha pasa a «Cliente anonimizado» y su nombre a «Cliente anónimo».
   - En «Cuenta» → cerrar cuenta, comprueba el aviso de qué se conserva y qué se borra. **No** cierres la cuenta.

### 7. Volver atrás

- **Solo el código:** publica en `main` el SHA anterior (`5feee74`). Funciona con la migración aplicada (sección 5). Los clientes ya anonimizados siguen protegidos por la base: no se pueden editar ni reactivar (la API anterior responde con su error genérico).
- **La migración:** no hace falta revertirla. Si hubiera que quitarla, se necesita una migración nueva que restaure los triggers anteriores; no se borra a mano.
- **Lo ya limpiado no vuelve:** los recibos borrados y los datos anonimizados solo se recuperan desde el volcado del paso 2 (sección 2.6 del runbook de Ventas).

## Riesgos del despliegue simultáneo

Render y Vercel publican a la vez y terminan en momentos distintos.

| Combinación | Qué pasa |
| --- | --- |
| Migración aplicada + API anterior | Funciona igual que antes (sección 5, ensayado). Una cuenta que se cierre en esa ventana la completa el trabajo anterior sin la fase de privacidad; cuando la API nueva esté *Live*, la reconciliación de los trabajos `COMPLETE` la limpia. |
| API nueva sin la migración | **No debe pasar**: la lectura de clientes falla y el trabajo de cierre reintenta sin avanzar. Por eso la migración va antes del push. |
| API nueva + panel anterior | Funciona. El panel anterior no muestra el botón; el resto no cambia. |
| API anterior + panel nuevo | Funciona. La vista previa responde 404 y la sección «Anonimizar cliente» no aparece. La pantalla de cierre ya muestra el texto nuevo, que describe lo que hará la limpieza en cuanto la API nueva esté *Live*. |

**Otros riesgos:**
- **Duración de la limpieza.** Cada vuelta procesa una cuenta y hasta 200 filas por paso. Una cuenta con muchos equipos o movimientos tarda varias vueltas; cada lote es una transacción corta y no bloquea a otras cuentas (toma solo el bloqueo de dinero de la cuenta cerrada).
- **Irreversible.** Lo que la limpieza borra o anonimiza no vuelve sin el volcado.
- **Choques de IMEI.** Un IMEI ya guardado con la forma `00` y 14 dígitos, o dos códigos anónimos iguales, no atascan la limpieza: cada equipo toma el primer código libre de su sucesión (una fila por sentencia). Solo fallaría si 1.000.000 de códigos seguidos estuvieran ocupados, lo que exigiría ese número de equipos en una cuenta.
