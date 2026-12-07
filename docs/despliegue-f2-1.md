# Runbook: Cartera por cobrar F2-1, esquema (`20261130100000_receivables_portfolio`)

Preparado el 30 de noviembre de 2026 para que el responsable aplique en producción la migración de F2-1 y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2), el volcado manual (2.1 a 2.6) y la cuenta de prueba (7.0). Sigue la estructura del [runbook de F2a-1](despliegue-f2a-1.md). Complementa [migraciones](migrations.md) y el [contrato de pagos y cartera, sección 19](sales-payments-cartera-contract.md#19-esquema-f2-1-implementado).

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261130100000_receivables_portfolio` | **Solo añade**, en una transacción con `lock_timeout` de 5 s. Crea: el valor `RECEIPT_ALLOCATION` y el tipo `OpeningDebtStatus`; la columna nula `customers."creditLimit"`; 3 tablas (`customer_opening_debts`, `customer_receipts`, `receivable_due_date_changes`); `openingDebtId` y `receiptId` en `sale_payment_entries` (cuyo `saleId` deja de ser obligatorio) y `openingDebtId` en `customer_credit_entries`; FKs compuestas por dueño con `ON DELETE RESTRICT`; CHECK; índices de cartera (3 parciales); 9 funciones nuevas, 5 sustituidas y 9 triggers. Sustituye las CHECK de tipo de los dos libros por versiones que admiten lo anterior y lo nuevo. **No modifica ninguna fila.** |
| API (`catalog-api`) | Cliente de Prisma con los modelos nuevos; `creditLimit` se omite en las respuestas de clientes (JSON no admite `BigInt`); el ensayo nuevo `test:receivables-schema-postgres` y el de F2a-1 adaptado (un cambio de vencimiento va con su registro). **Sin rutas nuevas ni cambios de comportamiento.** El fiado sigue apagado. |
| Frontend (`catalog-generator`) | Sin cambios. |

**Ensayo de la migración (30/11/2026)** en un clúster PostgreSQL 17 local desechable: `test:receivables-schema-postgres` aplica las 42 migraciones anteriores, escribe un anticipo de F2a con SQL, aplica F2-1 (menos de 1 s) y comprueba la ausencia de deriva frente a `schema.prisma`, las CHECK, el aislamiento entre cuentas por FK, el historial inmutable, las invariantes al confirmar (ejemplo 5.4 incluido) y que los servicios actuales de ventas y clientes siguen funcionando. También pasaron `test:sales-postgres` (24 etapas), `test:sale-payments-postgres`, `test:sale-payments-api-postgres` y `test:account-lock-postgres` con las 43 migraciones.

**Bloqueos:** `ALTER TABLE` sobre `customers`, `sale_payment_entries` y `customer_credit_entries` toma `ACCESS EXCLUSIVE`, y los índices parciales sobre `"Sale"` toman `SHARE` hasta el `COMMIT` (fracciones de segundo). Mientras tanto esperan las escrituras de ventas, clientes y pagos. Si otra transacción ocupa alguna de esas tablas más de 5 s, la migración falla sin cambios (paso 4). Elige un momento sin ventas en curso.

**Compatibilidad y orden: migración → push → API *Live*.**
- **El código publicado hoy (`d1c8a3b`) funciona con el esquema nuevo:** su cliente de Prisma no conoce las columnas nuevas; todo lo que escribe sigue teniendo venta (`saleId`) y cumple las CHECK nuevas; los triggers sustituidos se comportan igual para las ventas; y nunca cambia un vencimiento ya fijado (con el fiado apagado no fija ninguno).
- **La API nueva necesita la migración:** su cliente nombra `openingDebtId` y `receiptId` en cada lectura del libro de pagos. Sin la migración fallarían el detalle de ventas, Historial y los cobros. Por eso la migración va antes del push.
- El frontend no cambia; Vercel puede reconstruir sin efecto.

## 0. Preparación (sin tocar producción)

```powershell
git status                          # limpio, en la rama que se va a publicar
git log --oneline -5
```

Verifica localmente la versión que se publicará. Las pruebas de la API no deben depender de `.env` (ver [estado](estado.md#pendientes-vigentes)): da valores de prueba solo a ese proceso.

```powershell
cd catalog-api;          npm.cmd ci; npm.cmd run build; npm.cmd test
cd ..\catalog-generator; npm.cmd ci; npm.cmd run lint; npm.cmd run build; npm.cmd test
```

Opcional, con un clúster local de prueba (nunca producción):

```powershell
cd catalog-api; npm.cmd run build
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:receivables-schema-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, abre [`docs/sql/verify-receivables-preflight.sql`](sql/verify-receivables-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. Ejecuta cada `SELECT` por separado.

| Consulta | Esperado | Si no se cumple |
| --- | --- | --- |
| 1. Objetos que crea la migración | 0 filas. | Algún objeto ya existe y la migración fallaría completa: **no migres** y revisa de dónde viene. |
| 2. Columnas nuevas y `RECEIPT_ALLOCATION` | 0 filas. | Igual que la 1. |
| 3. Registro de Prisma | Una fila: `20261126100000_sale_payments_ledger` con `aplicada = true` y `revertida = false`. Ninguna fila de F2-1. | Sin F2a-1: **detente** y aplica antes el [runbook de F2a-1](despliegue-f2a-1.md). Con fila de F2-1: alguien la aplicó o la intentó (paso 4). |
| 4. Filas de los libros | Informativo: anota las cifras. | — |
| 5. Transacciones de más de un minuto | Idealmente 0 filas. | Espera a que terminen o elige otro momento. |

## 2. Respaldo: volcado manual obligatorio

El plan de Supabase es Free: no hay copias automáticas recuperables. Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra.

## 3. Aplicar la migración

Prisma no lee ningún `.env` (desde T-2): solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama que se publicará activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261130100000_receivables_portfolio`. Si hay cualquier otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

En el SQL Editor, repite las consultas previas:
- **Consulta 1:** ahora **25 filas**: 3 `table`, 1 `type`, 9 `function`, 9 `trigger` y 3 `index`.
- **Consulta 2:** 5 filas.
- **Consulta 3:** las dos migraciones con `aplicada = true` y `revertida = false`.
- **Consulta 4:** las mismas cifras que antes.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla: P3018 / P3009

La migración es una sola transacción (`BEGIN … COMMIT`): si falla, **no deja cambios parciales**. Eso incluye el valor de enum nuevo.

1. `migrate deploy` muestra `P3018`. Un nuevo intento mostraría `P3009`: no reintentes a ciegas.
2. Causas esperables:
   - `canceling statement due to lock timeout`: otra transacción ocupaba una tabla más de 5 s;
   - un objeto con el mismo nombre (consulta 1 o 2 con filas);
   - un permiso insuficiente del usuario de conexión.
3. Confirma que las consultas 1 y 2 vuelven a dar 0 filas: nada quedó creado.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261130100000_receivables_portfolio
   ```

5. Si fue el bloqueo, repite desde el paso 1 en un momento sin actividad. En cualquier otro caso, **no publiques el código** hasta resolver la causa. No crees ni borres objetos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien, con autorización, publica la rama en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar Render

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma, y `GET https://<API>/api/health` → 200.
2. **Vercel:** sin cambios de frontend. Si reconstruye, comprueba que el deployment quede *Ready*.

## 7. Prueba de humo, en la cuenta de prueba

En la **cuenta de prueba** (ventana privada, ver 7.0 del runbook de Ventas), nunca en la cuenta real. Usa el prefijo `HUMO`.

1. **Clientes.** Abre Clientes: el listado y una ficha cargan como antes. Crea «HUMO F2-1» y edítalo: funciona y no aparece nada nuevo.
2. **Venta con cobro.** En Vender, crea una venta con ese cliente, cóbrala en parte (anticipo) y luego cobra el resto y entrégala desde Historial. El detalle muestra los pagos como antes.
3. **Anular y reemplazar** un pago de esa venta entregada: funciona como antes.
4. **Pedido.** Convierte un pedido de prueba en venta confirmada: abre su detalle como antes.
5. **Base de datos** (SQL Editor, solo lectura):

   ```sql
   SELECT count(*) FROM customer_opening_debts;
   SELECT count(*) FROM customer_receipts;
   SELECT count(*) FROM sale_payment_entries WHERE "saleId" IS NULL;
   ```

   Esperado: 0, 0 y 0. Nada usa todavía la cartera.

Si un paso falla, anota el mensaje y **no reviertas el esquema**: vuelve al código anterior (Recuperación).

## 8. Cierre

- Anota en [estado](estado.md) la fecha, el SHA publicado, el registro del volcado y el resultado de la prueba de humo.
- Los datos de humo quedan en la cuenta de prueba.
- Conserva el volcado hasta confirmar que producción funciona con normalidad y luego aplica tu política de borrado: contiene datos personales.

## Recuperación de aplicación

- Volver al código anterior (`d1c8a3b`) es compatible con el esquema nuevo: las tablas y columnas nuevas quedan sin uso. No hace falta revertir la migración.
- No borres tablas, columnas, valores de enum ni triggers por SQL para «volver atrás». Cualquier cambio posterior va en una migración nueva revisada.
- Restaurar el volcado sobre producción pierde todas las escrituras posteriores y es el último recurso, con decisión explícita (2.6 del runbook de Ventas).
