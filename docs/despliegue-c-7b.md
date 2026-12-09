# Runbook: Catálogo C-7b, recibos de la tienda sin datos personales (`20261209100000_store_operations`)

Preparado el 9 de diciembre de 2026 para que el responsable aplique en producción la migración de C-7b y publique el código que la acompaña. Lo ejecuta **una sola persona**, paso a paso, y se detiene ante cualquier resultado distinto del esperado. Este documento no autoriza a ningún agente a ejecutarlo.

Reutiliza los procedimientos del [runbook de Ventas](despliegue-2026-11-ventas.md): la PowerShell dedicada con la URL leída sin eco (2.2) y el volcado manual (2.1 a 2.6). Contrato: [Catálogo, 7](catalog-contract.md#7-privacidad-y-seguridad).

**Requisitos:**
1. C-2 (`20261207100000_catalog_block_schema`) está aplicada (consulta 6).
2. C-7 está en `main` y desplegada: es el código con el que convive la migración hasta el push.
3. Ningún recibo de la tienda tiene una forma desconocida ni eventos (consultas 2 y 3).

## Qué se despliega

| Pieza | Efecto |
| --- | --- |
| `20261209100000_store_operations` | Una transacción con `lock_timeout` de 5 s. **Tabla nueva `store_operations`** (`ownerId`, `operationId`, `kind`, `requestHash`, `result`, `createdAt`; clave `(ownerId, operationId)`; FK al dueño). Un CHECK solo admite los 7 tipos de la tienda, un sha-256 y un `result` plano con números, booleanos e identificadores (solo en claves terminadas en `Id`). Un trigger rechaza todo `UPDATE` y solo permite `DELETE` si la cuenta está cerrada. **Mueve los recibos de la tienda** de `compatibility_operations`: los copia quitando los datos personales y los borra de allí; los de cuentas ya cerradas solo se borran. Para ese borrado desactiva el trigger `compatibility_receipt_immutable` dentro de la transacción y lo vuelve a activar antes del `COMMIT`, después de comprobar las cuentas. **Trigger nuevo** en `compatibility_operations`: rechaza un recibo de la tienda. Los recibos de Inventario y Garantías no cambian. |
| API (`catalog-api`) | El borrado de catálogo, crear y publicar la tienda, destacados, categorías y «Mi negocio» escriben y leen sus recibos en `store_operations`. El cierre de cuenta los borra. Las respuestas no cambian. |
| Frontend (`catalog-generator`) | Sin cambios. |

**Qué se quita de cada recibo:**

| Tipo | Antes | Después |
| --- | --- | --- |
| `STORE_CREATE` (C-6) | La tienda completa: nombre, WhatsApp, teléfono, correo, dirección, NIT, horario, redes, condiciones… | `{ storeId }` |
| `STORE_PUBLICATION` (C-6) | Igual que el anterior | `{ published }` |
| `STORE_CATEGORIES` | Cada categoría con su nombre, icono y cifras | `{ count }` (las categorías se vuelven a leer al repetir) |
| `STORE_CREATE` y `STORE_PUBLICATION` (C-7), `STORE_FEATURED`, `BUSINESS_PROFILE`, `BUSINESS_LOGO`, `CATALOG_DELETE` | Solo identificadores, estados y cantidades | Lo mismo, sin `resourceId` (el hash ya lo incluye) |

**Ensayo local (9/12/2026, PostgreSQL 17):** `test:c-7b-migration-postgres` aplica las 50 migraciones anteriores y escribe 9 recibos de la tienda como los escribieron C-1b, C-6 y C-7 (3 con nombre y WhatsApp, uno de una cuenta cerrada) y 2 de Inventario y Garantías con un evento. Aplica C-7b en **0,9 s** (incluye el proceso de Prisma). Quedan 8 recibos movidos sin ningún dato personal, con su dueño, fecha y hash. El de la cuenta cerrada se borra. Inventario y Garantías quedan idénticos. Con un recibo de forma desconocida, la migración falla sin dejar cambios.

**Bloqueos:** hasta el `COMMIT`, que en el ensayo tardó menos de un segundo, esperan las escrituras de Inventario y Garantías que guardan recibo (`compatibility_operations`) y las que crean o cambian una fila de `users` (la FK nueva toma ese bloqueo: registro, cambios de la cuenta). Ventas, Cartera y la tienda pública no esperan: solo leen `users`. Elige un momento tranquilo.

**Compatibilidad y orden: migración → push inmediato → API *Live*.**
- **Ventana entre la migración y la API nueva *Live*:** la API anterior (C-7) intenta guardar sus recibos de la tienda en `compatibility_operations` y el trigger nuevo lo rechaza. Crear o publicar la tienda, destacados, categorías, «Mi negocio» y eliminar el catálogo responden un error genérico y **no cambian nada** (la transacción se deshace). Al reintentar con la API nueva funcionan. Inventario, Vender, Pedidos, Cartera, Garantías y la tienda pública siguen igual. Por eso el push va justo después de migrar.
- **Por qué se rechaza y no se permite:** un recibo escrito allí en la ventana no se podría borrar nunca, ni siquiera con el cierre de la cuenta.
- **API nueva sin la migración** (si se publica antes): esas mismas operaciones fallan porque falta la tabla, y los cierres de cuenta no terminan. Reintentan solos y terminan en cuanto se aplique la migración. No publiques antes de migrar.
- **API nueva con el frontend anterior, o al revés:** sin diferencias. El frontend no cambia y las respuestas tienen la misma forma.
- **Cierres de cuenta en la ventana:** el cierre con la API anterior no borra los recibos de `store_operations`. El worker repasa cada 5 minutos los cierres ya terminados, así que la API nueva los borra sola. La consulta 5b lo comprueba.
- **Repetir una operación hecha antes de migrar:** con la API nueva responde lo mismo que la primera vez (el hash no cambia). Con la API anterior en la ventana falla como cualquier otra.

## 0. Preparación (sin tocar producción)

```powershell
git status                           # limpio, en la rama c-7b
git fetch origin
git log --oneline origin/main..c-7b  # lo que se va a publicar
cd catalog-api;          npm.cmd ci; npm.cmd run build; npm.cmd test
cd ..\catalog-generator; npm.cmd ci; npm.cmd run lint; npm.cmd run build; npm.cmd test
```

Opcional, con un clúster local de prueba (nunca producción), con mensajes en inglés (`lc_messages = C`):

```powershell
cd catalog-api; npm.cmd run build
$env:ALLOW_LOCAL_DB_TESTS = "1"
'postgresql://<usuario>@127.0.0.1:<puerto>/catalogo_test' | npm.cmd run test:c-7b-migration-postgres
```

Esperado: `"success": true`. Anota el SHA que hoy sirve producción en Render y en Vercel.

## 1. Consulta previa de solo lectura

En Supabase → SQL Editor de producción, pega [`docs/sql/verify-c-7b-preflight.sql`](sql/verify-c-7b-preflight.sql). Es `READ ONLY` y termina en `ROLLBACK`. No muestra el contenido de ningún recibo, solo cuentas y una huella. Ejecuta cada `SELECT` por separado (1b, 4b y 5b van comentadas porque solo sirven después de migrar).

| Consulta | Esperado antes | Si no se cumple |
| --- | --- | --- |
| 1. Recibos de la tienda por tipo | Informativo: anota `recibos` y `de_cuentas_cerradas` de cada tipo. `con_nombre`, `con_whatsapp` y `con_otros_datos` dicen cuántos guardan esos datos. | — |
| 2. Recibos que no se pueden limpiar | `0`. | La migración fallaría completa. **Detente** y avisa: hace falta saber qué forma tienen. No los borres con SQL. |
| 3. Recibos de la tienda con eventos | `0`. | Igual que la 2. |
| 4. Huella de Inventario y Garantías | Informativo: anota `recibos`, `huella` y `eventos`. | — |
| 5. Objetos nuevos | 0 filas. | Ya existe alguno y la migración fallaría: **no migres**. |
| 6. Registro de Prisma | Una fila, C-2, con `aplicada = true` y `revertida = false`. | Sin C-2: aplica antes el [runbook de C-2](despliegue-c-2.md). Con una fila de C-7b: alguien la aplicó o la intentó (paso 4). |
| 7. Transacciones de más de un minuto | Idealmente 0 filas. | Espera o elige otro momento. |

## 2. Respaldo: volcado manual obligatorio

Haz el volcado (`pg_dump`) de los pasos **2.1 a 2.4** del runbook de Ventas en la PowerShell dedicada y regístralo: fecha, tamaño, ruta fuera del repositorio y SHA-256, nunca la URL. Sin volcado verificado no se migra. El volcado contiene los recibos antiguos con datos personales: guárdalo como cualquier otro respaldo y bórralo cuando venza su retención.

## 3. Aplicar la migración

Prisma no lee ningún `.env`: solo usa la `DATABASE_URL` de esta terminal. Si falta, `migrate` se detiene con «Falta DATABASE_URL» sin conectarse. Bórrala al terminar, aunque algo falle.

Ten lista la autorización del push (paso 5): la ventana entre este paso y la API nueva *Live* debe ser corta.

En la misma PowerShell dedicada, dentro de `catalog-api`, con la rama `c-7b` activa y `$env:DATABASE_URL` cargada según 2.2 (conexión directa o *Session pooler*, nunca el puerto 6543):

```powershell
npm.cmd exec prisma -- migrate status
```

Esperado: **exactamente una** pendiente, `20261209100000_store_operations`. Si hay otra pendiente o fallida, detente.

```powershell
npm.cmd run prisma:migrate:deploy
npm.cmd exec prisma -- migrate status
```

Esperado: `All migrations have been successfully applied` y después `Database schema is up to date!`.

Retira la variable y cierra la ventana: `Remove-Item Env:DATABASE_URL; $dumpUrl = $null`. Sigue con el paso 5 y vuelve después a las consultas del paso 6.

No uses `migrate dev`, `db push`, `migrate reset` ni `migrate resolve --applied` contra producción.

## 4. Si falla

La migración es una sola transacción: si falla, **no deja cambios parciales** y el trigger de `compatibility_operations` sigue activo.

1. `migrate deploy` termina con error. Un nuevo intento muestra `P3009`: no reintentes a ciegas.
2. Busca la causa con la consulta previa: un recibo que no se puede limpiar (2), uno con eventos (3), un objeto que ya existe (5) o una transacción larga que agotó los 5 s de espera (7). Si las cuentas no cuadran, el error dice `C7B_RECEIPT_COUNTS` con las cifras, sin datos de nadie. El error exacto queda en los logs de Postgres de Supabase.
3. Confirma que la consulta 5 da 0 filas y que la 1 da las mismas cifras que antes.
4. Marca la migración como revertida:

   ```powershell
   npm.cmd exec prisma -- migrate resolve --rolled-back 20261209100000_store_operations
   ```

5. Resuelta la causa, repite desde el paso 1. Si no la encuentras, **no publiques el código**. No crees ni borres objetos ni recibos a mano.

## 5. Publicar el código

Solo después de que el paso 3 termine bien y con autorización, publica la rama `c-7b` en `main` (avance rápido) y empuja. Render y Vercel despliegan a la vez.

## 6. Comprobar el despliegue

1. **Render:** un deploy *Live* para el SHA publicado, logs de arranque sin errores de Prisma y `GET https://<API>/api/health` → 200.
2. **Vercel:** deployment *Ready* para el mismo SHA.
3. **SQL Editor** (solo lectura), repite las consultas y quita los `--` de 1b, 4b y 5b:

   | Consulta | Esperado después |
   | --- | --- |
   | 1 | 0 filas. |
   | 2 y 3 | `0`. |
   | 4 | La misma huella, si nadie usó Inventario ni Garantías entre medias (si alguien lo hizo, `recibos` crece y la huella cambia: es normal). |
   | 5 | 7 filas: la tabla, 2 reglas, 2 funciones y 2 triggers. |
   | 6 | C-2 y C-7b con `aplicada = true` y `revertida = false`. |
   | 1b | Por tipo, `recibos` = lo anotado en 1 menos `de_cuentas_cerradas` (más, si alguien usó la tienda entre medias), y 0 en `con_nombre`, `con_whatsapp` y `con_otros_datos`. |
   | 4b | Una fila, `compatibility_receipt_immutable`, con `activo = O`. |
   | 5b | `0`. Si una cuenta se cerró en la ventana puede dar más: repítela 10 minutos después; debe bajar a 0. |

4. **En la cuenta de prueba** (ventana privada), nunca en la real:
   - En Ajustes → Mi negocio, cambia el horario y guarda: se guarda.
   - En Catálogo → Categorías, cambia el orden y guarda: se guarda y la lista sale con sus nombres.
   - Destaca un producto y quítalo.
   - Despublica la tienda y vuelve a publicarla.
   - Inventario: crea un producto «HUMO C7b» y archívalo.
5. **SQL Editor:** repite 1b. Las cuentas de `BUSINESS_PROFILE`, `STORE_CATEGORIES`, `STORE_FEATURED` y `STORE_PUBLICATION` subieron y los datos siguen en 0. La consulta 1 sigue en 0 filas.

## 7. Si hay que volver a la API anterior

**No reviertas el esquema.** Con la API anterior y el esquema nuevo, la tienda y «Mi negocio» no pueden guardar (su recibo se rechaza); todo lo demás funciona. Lo recomendado es corregir hacia delante.

Si de verdad hay que volver a la API anterior durante un tiempo, el dueño puede quitar solo el trigger que rechaza esos recibos, con su autorización y en el SQL Editor:

```sql
DROP TRIGGER compatibility_operations_no_store_receipts ON compatibility_operations;
```

Mientras siga quitado, la API anterior vuelve a escribir recibos de la tienda en `compatibility_operations`. Los de C-7 no guardan nombre ni WhatsApp, pero los de categorías guardan sus nombres, y ninguno se borra con el cierre de cuenta. Limpiarlos después exige otra migración como esta.
