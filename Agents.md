# Instrucciones del proyecto Catalogo

## Contexto

Este proyecto está en producción.

- Frontend: Next.js, React, TypeScript y Tailwind.
- Backend: Express, TypeScript, Prisma y PostgreSQL.
- Storage: Supabase.
- Frontend: Vercel.
- API: Render.
- Autenticación mediante JWT en cookie HttpOnly y proxy same-origin.
- Pedidos gestionados desde el catálogo público y WhatsApp.

## Restricciones

- No modificar credenciales ni archivos de entorno reales.
- No ejecutar acciones contra producción.
- No cambiar la política de inventario sin autorización.
- No modificar migraciones aplicadas.
- No actualizar dependencias mayores junto con cambios funcionales.
- No reorganizar el repositorio mientras se corrigen problemas prioritarios.
- No eliminar funciones existentes sin comprobar sus consumidores.
- Proteger los cambios locales que todavía no estén confirmados.
- Responder y documentar siempre en español.
- No leer `.env`, `.env.*` ni archivos de credenciales o claves, ni imprimir variables de entorno. Si una tarea parece necesitarlo, detente y pregunta.
- No consultar producción de ninguna forma, ni siquiera solo para leer: API desplegada, base de datos, Supabase, Render, Vercel. Esto incluye comandos de Prisma (`migrate status`, `db pull`, `studio`, etc.) contra una `DATABASE_URL` real. Para comprobar migraciones en producción, pídele al dueño que lo haga él.
- Un push a `main` despliega automáticamente la API (Render) y el frontend (Vercel) a la vez. Nunca hagas merge ni push a `main` sin la autorización explícita del dueño en el mismo turno. Por eso cada fase debe funcionar con la API nueva y el frontend viejo, y al revés.

## Prioridades

1. Seguridad y autorización multiusuario.
2. Integridad de pedidos, precios e inventario.
3. Privacidad de datos personales.
4. Pruebas de integración y E2E.
5. Estabilidad del despliegue y migraciones.
6. Accesibilidad.
7. Rendimiento y SEO.
8. Refactorización estructural.

## Reglas del dominio

- Los precios y totales se calculan en el servidor.
- No se confía en precios, propiedad de recursos o permisos enviados por el cliente.
- Toda operación privada debe limitarse al usuario autenticado.
- Las órdenes deben conservar una instantánea de sus productos.
- Las transiciones de estado deben respetar las reglas del dominio.
- El JWT nunca debe almacenarse en localStorage.
- Los datos personales no deben aparecer en logs.
- Los recibos de idempotencia guardan identificadores, estados y cantidades, nunca datos personales.
- Las pruebas nunca deben usar producción.
- Toda tabla o columna nueva con datos personales (nombres, teléfonos, correos, direcciones, documentos, notas, motivos escritos por el cliente, proveedores, referencias de pago, IMEI o seriales; por ejemplo, las de F4) debe entrar en la fase de privacidad del cierre de cuenta (`ACCOUNT_PRIVACY_STEPS` en `catalog-api/src/services/privacy-cleanup.ts`), en «Anonimizar cliente» (`customer-privacy.service.ts`) si guarda datos de un cliente, y, si la tabla es inmutable, en `privacy_update_ok` / `privacy_delete_ok` de una migración nueva. Siémbrala en `src/scripts/privacy-fixture.ts` para que `test:s-3-migration-postgres` la compruebe. Detalle: [diagnóstico S-1, 11](docs/s-1-diagnostico.md#11-s-3-limpieza-de-privacidad-al-cerrar-y-anonimizar-cliente-implementada-rama-s-3).

## Propiedad de los datos (desde A-1a)

Los datos son de un **negocio** (`businesses`), no de una persona. Contrato: [business-contract.md](docs/business-contract.md).

- `ownerId` y `userId` en las tablas de datos son el **id del negocio** y apuntan a `businesses`. El negocio propio de cada cuenta tiene el mismo id que su usuario, por eso las columnas conservan el nombre. En código nuevo llámalo `businessId`.
- Una tabla nueva con datos lleva su columna de negocio con FK a `businesses`, nunca a `users`. Entre tablas del mismo negocio, la FK es compuesta e incluye esa columna.
- El autor de un cambio lleva una FK **compuesta** (negocio, persona) a `business_members ("businessId", "userId")`. Sale de la sesión, nunca del cuerpo de la petición.
- Un miembro **nunca se borra ni se mueve**: se desactiva. Un negocio no se borra ni se reabre, y abierto siempre tiene un dueño activo. Lo hace cumplir la base (`BUSINESS_MEMBER_IMMUTABLE`, `BUSINESS_IMMUTABLE`, `LAST_OWNER`).
- Solo apuntan a `users` las cosas de la propia persona: `account_action_tokens`, `account_closure_jobs`, `business_members` y el autor de `inventory_movements`, que valida el trigger `inventory_movement_audit`.
- Todo endpoint privado nuevo entra en `src/scripts/business-isolation-cases.ts`. `test:business-isolation-postgres` falla si una ruta no está declarada, y `test:business-members-postgres` la recorre con un miembro de dos negocios.
- **La persona y el negocio son dos ids (desde A-1b).** Una ruta privada obtiene el negocio solo con `inBusiness(req, businessId => …)` (`catalog-api/src/config/business-context.ts`), nunca con `req.user.id` ni `req.business`. Quien firma un cambio es siempre `authorIn(businessId)`. Una prueba unitaria lee el código y falla si no se cumple.
- **Quién hizo cada cosa (desde A-1c).** El bloqueo del negocio (`lockAccountForMoney` o `lockInventoryOwner`) anota en la transacción quién actúa, y la base lo pone en `actorId`. Toda escritura en una tabla con `actorId` va en una transacción que tomó antes ese bloqueo. Lo que hace el sistema lleva `actorId: null` explícito. Una acción que no deja otro rastro llama a `recordActivity` (`catalog-api/src/repositories/business-activity.ts`): solo ids y nombres fijos, nunca textos. `actorId` no sale en ninguna lectura (`omit` en `config/prisma.ts`): para mostrarlo hay que pedirlo.
- El negocio llega en `X-Business-Id` y sin cabecera es el propio. Un problema del negocio responde 403 `BUSINESS_UNAVAILABLE`, **nunca 401**: el panel cerraría la sesión. Las rutas de la propia persona (`/me`, `/auth`, `/admin`) usan `authenticatePerson`.
- Todo cambio de un miembro toma primero `accountClosureMoneyLock` de ese negocio.

## Orden de bloqueo (dinero y existencias)

Toda operación nueva o modificada que mueva dinero o existencias (ventas, pagos, abonos, saldos a favor, gastos, movimientos y lotes de inventario, conversión de pedidos) sigue este orden dentro de **una sola transacción**:

1. `lockAccountForMoney(tx, ownerId)` (`catalog-api/src/repositories/account-lock.ts`), siempre lo primero. Toma `pg_advisory_xact_lock(hashtext('account-money-v1'), hashtext(ownerId))` y después, `FOR SHARE`, el negocio abierto (`businesses`) y la membresía activa de quien actúa (`business_members`, desde A-1b).
2. Otros bloqueos de asesoría por cuenta, si hacen falta (`inventory-identity-v1`…).
3. Recibo de idempotencia.
4. Filas `FOR UPDATE`, por tipo y después por `id`: pedido → cliente → venta o deuda inicial → reclamo de garantía (`warranty_claims`, desde I-6) → orden de servicio (`service_orders`, desde F4-1) → proveedor (`suppliers`, desde F2c-1) → compra (`purchases`) → deuda inicial con un proveedor (`supplier_opening_debts`) → devolución al proveedor (`supplier_returns`, desde F2c-7) → filas de gastos → lote → artículos de inventario → unidades con IMEI (`inventory_units`, desde I-5a).

Reglas:
- El cierre de cuenta toma `accountClosureMoneyLock` de cada negocio de la persona, por id, y después pedidos → catálogos → `users` `FOR UPDATE` → `businesses` (desde A-1a, el trigger `user_closes_business` cierra el negocio). **Siempre `users` antes que `businesses`:** `guard_closed_catalog_write` los toma en ese orden. No muevas `users` al principio del cierre: el trigger `guard_closed_catalog_write` toma `users` después del pedido o del catálogo.
- No crees bloqueos de asesoría nuevos para dinero o existencias (como el antiguo `expenses-v1`): usa el de la cuenta.
- No bloquees un pedido, un catálogo ni otra fila antes del paso 1 en una operación de dinero o existencias.
- Las lecturas no toman este bloqueo.
- Detalle y pruebas: [contrato de pagos, 15.A](docs/sales-payments-cartera-contract.md#15-correcciones-del-planificador) y `npm.cmd run test:account-lock-postgres`.

## Validación obligatoria

Después de cada modificación ejecuta las comprobaciones específicas del módulo afectado y, antes de cerrar una tarea, los scripts disponibles de:

- lint
- typecheck
- test
- build

Si un script no existe, informa de ello; no instales herramientas nuevas automáticamente.
