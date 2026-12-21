# Despliegue de T-4

T-4 hace que la API se recupere sola cuando pierde la conexión con la base. Publicada en `main` desde la rama `t-4`, con push autorizado por el dueño el 21/12/2026. **Sin migración y sin cambios del panel.**

## Qué pasaba

Tras una pausa, la red o el pooler olvidan conexiones que el pool de Prisma todavía guarda, sin cerrarlas. Reproducido en local con un proxy que congela las conexiones abiertas:

1. La primera consulta en cada conexión olvidada no termina nunca. El `timeout` de la transacción no la corta, `socket_timeout` tampoco y `$disconnect` también se queda esperando.
2. Cuando todas las conexiones del pool están así, cada transacción nueva falla a los 2 s con `P2028`. El proceso no sale de ese estado.
3. Un cliente de Prisma nuevo, en el mismo proceso y al mismo tiempo, responde en 50 ms.

| Hipótesis | Resultado |
| --- | --- |
| 1. Red dentro de una transacción | **Sí, pero no al leer Inventario**, que ya firmaba las fotos fuera. Estaba en la cola de borrado de fotos (`product-image-cleanup-worker.ts`), el cierre de cuenta (`account-closure-worker.ts`) y la subida de banners (`storage.service.ts`). Cada una ocupaba una conexión mientras Storage respondía. |
| 2. Conexiones muertas en el pool | **Sí. Es la causa que reproduce el síntoma.** |
| 3. Pooler en modo transacción | **Sin comprobar:** depende de la URL de Render, que solo ve el dueño (paso 1). |
| 4. Un error guardado en memoria | **Sí, en la práctica:** el cliente único de `config/prisma.ts` conservaba su pool inservible. Además, los dos procesos de fondo quedaban parados para siempre si una consulta suya se colgaba (`running = true`). |

**Lo que no se explica desde el código:** que *Restart service* no lo arregle y *Manual Deploy* sí. Los dos arrancan un proceso nuevo. Si vuelve a pasar con T-4, mira el paso 4.

## Qué cambia

- **Lecturas con límite y un solo reintento** (`config/database-recovery.ts`). Ante `P1001`, `P1017`, `P2028`, un fallo al conectar o una lectura sin respuesta, se crea un cliente nuevo y se repite una vez. El anterior termina lo que tenga en curso y se cierra a los 65 s: una venta de otra petición no se corta. Cubre la sesión de cada petición, el inicio de sesión, Inventario, Inicio, la tienda, Gastos, Cartera y Mi negocio.
- **Las escrituras nunca se repiten solas.** Reintentar desde el panel sigue siendo seguro por su `operationId`.
- **Una falla de la base ya no cierra la sesión.** La API respondía 401 y el panel borraba la cookie. Ahora responde 503 `DATABASE_UNAVAILABLE`.
- **Storage fuera de las transacciones** en los tres lugares de la tabla.
- **Transacciones:** `maxWait` de 5 s y `timeout` de 10 s para las que no dicen los suyos.
- **Los procesos de fondo** comprueban la conexión cada 30 s, así que suelen encontrar el problema antes que una persona.
- **`/api/health`** hace `SELECT 1` con 2 s por intento, dos como mucho, y responde 503 si falla (antes 500).
- **Logs:** una línea JSON con el código, la operación, la duración y si fue el reintento. Sin datos personales.

## Runbook

### 1. Revisar `DATABASE_URL` en Render

Míralo en Render → *Environment*, sin copiarlo a ningún chat. Solo importan el servidor, el puerto y lo que va después de `?`.

| Si el puerto es | Qué es | Parámetros después de `?` |
| --- | --- | --- |
| **5432** en `…pooler.supabase.com` (recomendado) | *Session pooler*. La API es un proceso permanente y funciona por IPv4. | `connection_limit=5&max_idle_connection_lifetime=60&connect_timeout=10&pool_timeout=10` |
| **6543** | *Transaction pooler* | Los mismos **y además** `pgbouncer=true`. Sin él, Prisma falla de forma intermitente. |
| **5432** en `db.….supabase.co` | Conexión directa. Solo funciona con IPv6 o con el complemento de IPv4. | Si funciona, los mismos de la primera fila. |

- `max_idle_connection_lifetime=60`: Prisma descarta al usarla una conexión que lleva más de un minuto quieta (por defecto, 5 minutos). Probado en local: evita el fallo.
- `connection_limit=5`: mientras se reemplaza un cliente conviven dos pools. No uses `1`: una sola consulta lenta detiene todo lo demás.
- Si la URL ya trae `schema=…` u otro parámetro, consérvalo y únelos con `&`.
- **No se añade ninguna variable.** T-4 funciona sin este cambio; el cambio hace que el fallo ocurra menos.
- Las migraciones siguen igual: el dueño pone la URL directa o del *Session pooler* en su terminal, nunca la 6543. Por eso no hace falta `DIRECT_URL`.

### 2. Publicar

Con la autorización del dueño, avance rápido de `main` a `t-4` y push. Render y Vercel despliegan a la vez. La API nueva funciona con el panel anterior y al revés.

### 3. Comprobar

1. `GET https://<API>/api/health` → 200 con `"database":"ok"`.
2. Deja la app sin usar 30 minutos y abre Inventario. Debe cargar sin *Restart* ni *Manual Deploy*, y sin pedir la sesión de nuevo. La primera carga puede tardar: Render free tarda en despertar.
3. Repítelo uno o dos días. En los logs de Render busca `DB_`:
   - `DB_RECOVERABLE` seguido de `DB_RETRY_OK`: hubo una conexión perdida y se recuperó sola. Es lo esperado.
   - `DB_RETRY_FAILED` repetido: la base no responde ni con conexiones nuevas (paso 4).
4. El ping que mantiene despierta la API puede apuntar a `/api/health`, cada 10 minutos.

### 4. Si vuelve a pasar

`DB_RETRY_FAILED` repetido significa que el problema está entre Render y Supabase, no en el proceso. Antes de volver a desplegar, anota el `code` de esas líneas y mira en Supabase → *Database* cuántas conexiones hay abiertas y si el pooler llegó a su máximo.

### 5. Volver atrás

Publica de nuevo `d4783b7`. No hay migración ni datos que deshacer.

## Límites conocidos

- Una **escritura** que cae justo en una conexión colgada no se repite ni se corta: el panel espera hasta su propio límite. Como cada petición lee antes la sesión, lo normal es que ya encuentre conexiones nuevas.
- Las lecturas sin reintento propio (por ejemplo, Servicio técnico, Ventas o la importación) dependen de esa primera lectura de la sesión.
- Con la base muy ocupada, una lectura con `P2028` también cambia de cliente, como mucho una vez cada 10 s.

## Fuentes

[Supabase: Prisma](https://supabase.com/docs/guides/database/prisma), [Supabase: conectarse a Postgres](https://supabase.com/docs/guides/database/connecting-to-postgres), [Prisma 6: PostgreSQL](https://www.prisma.io/docs/orm/v6/overview/databases/postgresql), [Prisma 6: pool de conexiones](https://www.prisma.io/docs/orm/v6/prisma-client/setup-and-configuration/databases-connections/connection-pool).
