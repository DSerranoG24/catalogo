# Contrato de Negocio, miembros, roles y módulos (Bloque A) — v1

Estado: **aprobado por el dueño** (24/12/2026), con sus tres respuestas en la [sección 18](#18-respuestas-del-dueño). **A-1a** está en `main`, con sus cinco migraciones aplicadas en producción por el dueño (24/12/2026) ([runbook](despliegue-a-1a.md)). **A-1b** está en `main` (24/12/2026, sin migración). **A-1c** está en `main`, con su migración aplicada en producción por el dueño (24/12/2026) ([runbook](despliegue-a-1c.md)). A-2 y A-3 siguen pendientes.
Depende del [diagnóstico A-0](s-a-diagnostico.md), de los contratos de [ventas](sales-contract.md), [pagos y Cartera](sales-payments-cartera-contract.md), [inventario](inventory-v2-contract.md), [catálogo](catalog-contract.md), [Servicio técnico](service-contract.md), [Compras](purchases-contract.md) y [Gastos](expenses-contract.md), y de la privacidad ([S-1 a S-3](s-1-diagnostico.md)).

## 1. Propósito

Que un negocio pueda tener **varias personas**, cada una con su rol, y que cada negocio vea solo los módulos que usa. Los datos dejan de ser de una persona y pasan a ser del negocio. Para quien hoy trabaja solo, no cambia nada.

## 2. Decisiones

### 2.1 Del dueño (ya tomadas)

| # | Decisión |
|---|---|
| D1 | Los datos son del **negocio**. Una persona puede estar en **varios negocios**. |
| D2 | **Seis roles predefinidos**, con permisos sensibles que el dueño ajusta. Sin roles libres en la beta. |
| D3 | **Los permisos los hace cumplir el servidor**, no solo la pantalla. |
| D4 | **Cada acción que cambia datos registra qué persona la hizo**, además del negocio. |
| D5 | **La migración no borra nada.** Cada usuario actual pasa a ser dueño de su negocio y la app le queda idéntica. |
| D6 | Siguen todas las reglas: FK compuestas, historial inmutable, idempotencia, dinero en `BigInt`, orden de bloqueos y privacidad del cierre. |
| D7 | Apagar un módulo **nunca borra datos**, y la API lo hace cumplir. |
| D8 | **El técnico, por defecto, no entrega ni cobra.** El dueño puede darle el permiso sensible **«Cobrar al entregar»** (24/12/2026, 1b). |
| D9 | **Los permisos sensibles se ajustan por rol**, no por persona (24/12/2026, 2a). |
| D10 | **No se puede apagar un módulo con pendientes.** La app muestra la lista de pendientes, con enlaces para cerrarlos (24/12/2026, 3a). |

### 2.2 Técnicas (propuestas aquí)

| # | Decisión | Por qué |
|---|---|---|
| T1 | **El negocio propio de cada usuario tiene el mismo id que el usuario.** Los negocios adicionales tienen un id nuevo. | `ownerId` y `userId` ya contienen el id del negocio. No se reescribe ninguna fila, y siguen valiendo las FK compuestas, los recibos, los bloqueos, la numeración y las carpetas de fotos. |
| T2 | Las columnas siguen llamándose `ownerId` y `userId`. En el código nuevo se llaman `businessId`. | Renombrar 66 columnas obligaría a desplegar API y base a la vez. |
| T3 | El autor se valida con una FK compuesta (negocio, persona) hacia los miembros. Por eso **un miembro nunca se borra: se desactiva**. | La base rechaza a un autor de fuera, aunque el código falle. |
| T4 | El autor nulo significa «antes de A-1, o escrito por la API anterior»: fue el dueño. | No se inventa historia ni se tocan filas inmutables. |
| T5 | Un endpoint sin permiso declarado **se rechaza**. | Un olvido cierra la puerta, no la abre. |

**Alternativa descartada:** una columna `businessId` nueva en las 64 tablas de datos. Hay que reescribir todas las filas y desactivar los triggers de inmutabilidad mientras tanto, y las dos API tendrían que escribir las dos columnas. En el ensayo, con cien veces los datos, tardó 48 s con las tablas bloqueadas, frente a menos de 1 s por paso.

## 3. Entidades

### 3.1 Negocio (`businesses`)
- Id, fecha de apertura y de cierre, versión.
- **Perfil** (sección 6.3), **módulos apagados** y `accessVersion`, que sube cada vez que cambian permisos o módulos.
- Los datos visibles (nombre, NIT, logo) siguen en `business_profiles`.
- `openedAt` vacío: el negocio propio de alguien que entró por invitación y nunca abrió el suyo. No aparece en su lista. Se abre con «Crear mi negocio».

### 3.2 Miembro (`business_members`)
- Negocio, persona, rol, estado, fechas y **nombre para mostrar** (opcional, lo escribe quien administra: «Ana, mostrador»).
- Una persona aparece una sola vez por negocio. Puede haber varios dueños.

### 3.3 Invitación (`business_invitations`)
- Correo, rol (nunca dueño), quién invitó, vencimiento (**7 días**) y el hash del enlace. El enlace se muestra **una sola vez**.
- Una sola pendiente por correo y negocio.
- Se envía por correo y también se puede copiar para WhatsApp. **El enlace no basta:** hay que entrar con una cuenta de ese mismo correo, ya verificado.

### 3.4 Rol y permisos
- Los roles son un enum: `OWNER`, `ADMIN`, `SELLER`, `TECHNICIAN`, `STOCK`, `ACCOUNTANT`. Lo que abre cada uno vive en el código, en un solo archivo.
- `business_role_permissions` guarda **solo lo que el dueño cambió** respecto al valor por defecto.

### 3.5 Módulos activos
- Se guarda la lista de los **apagados**. Así, un módulo que se cree mañana nace encendido, y un negocio actual los tiene todos.

### 3.6 Actividad (`business_activity`)
- Quién, qué acción, sobre qué y cuándo. Solo ids: sin nombres, montos ni textos. Inmutable.

## 4. Estados y transiciones

```
Invitación: PENDING → ACCEPTED
            PENDING → REVOKED
            PENDING → vencida (se calcula con la fecha; no se escribe)
Miembro:    ACTIVE ⇄ INACTIVE
Negocio:    abierto → cerrado (definitivo)
```

| Transición | Quién | Regla |
|---|---|---|
| Invitar | Dueño o administrador | Un administrador no invita a otro administrador ni toca a un dueño. |
| Reenviar | Igual | Crea un enlace nuevo y anula el anterior. |
| Aceptar | La persona invitada | Con sesión, correo coincidente y verificado, y enlace vigente. Si ya fue miembro, se reactiva con el rol nuevo. Aceptar dos veces devuelve lo mismo. |
| Revocar | Dueño o administrador | Solo pendientes. |
| Cambiar de rol | Dueño; el administrador, solo entre vendedor, técnico, inventario y contador | Vale desde la petición siguiente. |
| Desactivar | Igual | Vale desde la petición siguiente. |
| Salir | La propia persona | Salvo el último dueño. |
| Nombrar otro dueño | Un dueño, con su contraseña o Google | El otro tiene que ser ya miembro activo. |
| Cerrar el negocio | Un dueño, con su contraseña o Google | Con la vista previa de siempre: deudas, saldos, ventas sin entregar y pedidos. |

**El último dueño** se protege en el servidor y en la base: un trigger rechaza dejar un negocio abierto sin dueño activo.

## 5. Roles y permisos

Hay 37 permisos por acción y 3 exclusivos del dueño. **Sensibles son seis**, los que el dueño puede encender o apagar **por rol**: costos, rebajas, anular, ajustar stock, reportes y «Cobrar al entregar». Los demás son fijos por rol en la beta.

| Permiso | Qué permite | Dueño | Admin. | Vendedor | Técnico | Inventario | Contador |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|
| `inicio.ver` | Abrir Inicio (cada cifra según los demás permisos) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `negocio.ver` | Leer los datos del negocio (salen en comprobantes) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `negocio.editar` | Cambiar Mi negocio y el logo | ✓ | ✓ | – | – | – | – |
| `tienda.ver` | Ver la configuración de la tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |
| `tienda.editar` | Cambiar la tienda y qué se publica | ✓ | ✓ | – | – | – | – |
| `clientes.ver` | Buscar y abrir clientes | ✓ | ✓ | ✓ | ✓ | – | ✓ |
| `clientes.editar` | Crear y corregir clientes | ✓ | ✓ | ✓ | ✓ | – | – |
| `clientes.privacidad` | Anonimizar o borrar clientes y pedidos | ✓ | ✓ | – | – | – | – |
| `pedidos.ver` | Ver pedidos | ✓ | ✓ | ✓ | – | – | ✓ |
| `pedidos.gestionar` | Confirmar y mover pedidos | ✓ | ✓ | ✓ | – | – | – |
| `ventas.ver` | Ver ventas y su detalle | ✓ | ✓ | ✓ | – | – | ✓ |
| `ventas.hacer` | Vender, entregar, recibir pagos y abrir garantías | ✓ | ✓ | ✓ | – | – | – |
| `ventas.rebajar` | **Sensible.** Cobrar por debajo del precio | ✓ | ✓ | – | – | – | – |
| `ventas.anular` | **Sensible.** Anular, devolver, revertir pagos y devolver dinero | ✓ | ✓ | – | – | – | – |
| `fiado.ver` | Ver Cartera y lo que debe un cliente | ✓ | ✓ | ✓ | – | – | ✓ |
| `fiado.cobrar` | Vender fiado y recibir abonos | ✓ | ✓ | ✓ | – | – | – |
| `fiado.administrar` | Plazos, cupos y deudas iniciales | ✓ | ✓ | – | – | – | – |
| `inventario.ver` | Ver productos y existencias, sin costos | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `inventario.editar` | Crear y editar productos, precios y fotos | ✓ | ✓ | – | – | ✓ | – |
| `inventario.excel` | Importar y exportar en Excel | ✓ | ✓ | – | – | ✓ | – |
| `inventario.ajustar` | **Sensible.** Entradas, salidas, ajustes, averiados e IMEI | ✓ | ✓ | – | – | ✓ | – |
| `costos.ver` | **Sensible.** Ver costos, utilidad y márgenes en cualquier pantalla | ✓ | ✓ | – | – | ✓ | ✓ |
| `servicio.ver` | Ver órdenes del taller | ✓ | ✓ | ✓ | ✓ | – | ✓ |
| `servicio.recibir` | Recibir, anotar, tomar fotos y registrar la aprobación | ✓ | ✓ | ✓ | ✓ | – | – |
| `servicio.reparar` | Diagnosticar, presupuestar, usar repuestos y marcar lista | ✓ | ✓ | – | ✓ | – | – |
| `servicio.cobrar` | **Sensible.** «Cobrar al entregar»: entregar, cobrar y recibir abonos del taller | ✓ | ✓ | ✓ | – | – | – |
| `servicio.clave` | Guardar, ver y borrar la contraseña del equipo | ✓ | ✓ | – | ✓ | – | – |
| `servicio.ajustes` | Ajustes del taller, abandono y pasar a inventario | ✓ | ✓ | – | – | – | – |
| `compras.ver` | Ver compras, proveedores y lo que se debe | ✓ | ✓ | – | – | ✓ | ✓ |
| `compras.registrar` | Registrar compras, proveedores y devoluciones | ✓ | ✓ | – | – | ✓ | – |
| `compras.pagar` | Pagar a proveedores y cargar deudas | ✓ | ✓ | – | – | – | – |
| `compras.anular` | Anular compras y revertir pagos | ✓ | ✓ | – | – | – | – |
| `gastos.ver` | Ver gastos | ✓ | ✓ | – | – | – | ✓ |
| `gastos.registrar` | Registrar, corregir y anular gastos | ✓ | ✓ | – | – | – | – |
| `reportes.ver` | **Sensible.** Ver totales, comparaciones y utilidad del negocio | ✓ | ✓ | – | – | – | ✓ |
| `actividad.ver` | Ver quién hizo qué | ✓ | ✓ | – | – | – | – |
| `miembros.administrar` | Invitar, cambiar de rol y desactivar (nunca a un dueño) | ✓ | ✓ | – | – | – | – |
| `permisos.ajustar` | Encender o apagar permisos sensibles | ✓ | – | – | – | – | – |
| `modulos.ajustar` | Encender y apagar módulos | ✓ | – | – | – | – | – |
| `negocio.cerrar` | Cerrar el negocio y nombrar otro dueño | ✓ | – | – | – | – | – |

**Reglas:**
- El dueño lo puede todo y sus permisos no se ajustan.
- Al contador solo se le pueden ajustar los de ver. Nunca escribe.
- «Cobrar al entregar» no trae consigo rebajar ni dar fiado: cada uno sigue pidiendo su permiso.
- Sin `costos.ver` no hay Compras: todas sus pantallas son costos. Al apagarlo, la pantalla lo avisa.
- **Un mismo endpoint puede pedir más de un permiso según el contenido:** rebajar en una venta, dar fiado, crear un producto con stock inicial o con costo. Lo decide el servidor al ver los datos.
- La rebaja se comprueba **cuando se aplica**. Si el dueño rebajó un borrador, el vendedor lo puede confirmar.

### 5.1 Ocultar costos y utilidad

Sin `costos.ver`, la respuesta **no lleva el campo** (no va en cero ni en nulo, que ya significan otra cosa). Aplica a ficha y listas de Inventario, movimientos, detalle de la venta, orden de servicio, Inicio y Excel.

- El catálogo de campos de costo vive en un solo lugar, y las respuestas pasan por él antes de salir.
- Una prueba siembra costos imposibles de confundir y recorre **todas** las lecturas con cada rol.
- Los mensajes de error tampoco: «por debajo del costo» no se le dice a quien no puede verlo.
- El dueño recibe todo como hoy, así que el panel anterior sigue funcionando.

### 5.2 Respuestas

| Caso | Respuesta |
|---|---|
| Sin sesión, o la cuenta de la persona se cerró | 401, y el panel cierra la sesión |
| Sin permiso | 403 `PERMISSION_DENIED`, «Tu rol no permite esto. Pídeselo a quien administra el negocio.» |
| No es miembro, está desactivado o el negocio se cerró | 403 `BUSINESS_UNAVAILABLE`; el panel ofrece elegir otro |
| Módulo apagado | 403 `MODULE_DISABLED`, con el módulo |
| Dato de otro negocio | 404, como hoy |
| La pestaña muestra un negocio y la sesión tiene otro | 409 `BUSINESS_CHANGED` |

**Ningún problema del negocio responde 401:** el proxy borra la cookie ante cualquier 401 y la persona perdería también sus otros negocios.

La matriz completa, con los 285 endpoints, está en el [Anexo A](#anexo-a-matriz-rol--endpoint). De los 263 endpoints de un negocio, el rol abre: administrador 263, vendedor 96, técnico 75, inventario 124 y contador 85, sin ajustes.

## 6. Módulos

**Siempre encendido (núcleo):** Inicio, clientes, caja y cobros, historial de ventas, pedidos ya recibidos, reportes, Mi negocio y miembros.

### 6.1 Qué apaga cada uno

| Módulo | Menú | Inicio | Búsqueda | API que se cierra | Tienda pública | Lo que ya existe |
|---|---|---|---|---|---|---|
| Vender | Vender (queda Historial) | «Nueva venta» y su primer paso | «Vender esto» | Crear, editar y confirmar ventas; convertir un pedido | Sigue; los pedidos quedan por atender | Las ventas se ven, se entregan, se cobran y se devuelven. Los borradores se guardan. |
| Inventario | Inventario e Importar | Stock bajo y agotados | Productos | Fichas, variantes, categorías, movimientos y Excel | No se puede: la Tienda lo necesita | Nada cambia de cantidad. Reaparece igual. |
| Tienda | Catálogo | Su primer paso y pedidos nuevos | — | `/store` y banners | Responde «no disponible» (404), también al pedir | Diseño, enlace y destacados se guardan. Los pedidos recibidos y los PDF ya enviados siguen. |
| Servicio técnico | Servicio técnico | Recordatorios, abandono y utilidad del taller | Órdenes | `/service-orders` y ajustes | Se oculta la sección de servicio | Las órdenes quedan como están. |
| Repuestos | Repuestos | — | Repuestos | Entradas y uso de repuestos | — | Los ya usados siguen contando en su orden. |
| Compras | Compras | Invertido, «Lo que debo» y vencidas | Proveedores | Compras, proveedores y devoluciones | — | El costo promedio no cambia. |
| Gastos | Gastos | Gastos, fijos y vencimientos | Gastos | `/expenses` y categorías | — | Los gastos ya registrados **siguen restando** en la utilidad. |
| Fiado | «Dar fiado» en Vender y taller | Vencidas, solo si hay saldo | — | Dar fiado nuevo, deudas iniciales y ajustes | — | Lo que ya deben se ve y **se sigue cobrando** en Cartera. |
| Campos de tecnología | IMEI, «También sirve para» | — | Por IMEI y por modelo | Unidades, marcas, modelos y compatibilidades | Filtro «¿Para qué celular buscas?» | Un producto que ya se maneja por IMEI lo sigue pidiendo al vender. |

**Regla general:** apagar impide **empezar** cosas nuevas; nunca impide ver ni terminar lo que toca dinero.

**Con pendientes no se apaga (D10).** El servidor los busca dentro de la misma transacción que apaga. Si hay alguno, responde 409 `MODULE_HAS_PENDING` con la cuenta de cada tipo, y la pantalla los lista con un enlace a cada uno. Pendiente es lo que quedó a medias con otra persona:

| Módulo | Pendientes |
|---|---|
| Vender | Ventas confirmadas sin entregar |
| Tienda | Pedidos sin atender |
| Servicio técnico | Órdenes sin entregar ni cerrar |
| Compras | Deudas y saldos a favor con proveedores |
| Gastos | Pagos programados ya vencidos |
| Inventario | Los de los módulos que lo necesitan |
| Repuestos | Órdenes abiertas con repuestos puestos |
| Fiado | Ninguno: lo que te deben se sigue cobrando siempre en Cartera |
| Campos de tecnología | Equipos con IMEI reservados o donde el proveedor |

Los borradores, los productos y las plantillas de gastos fijos no son pendientes: se guardan. A-3a confirma esta lista con el dueño antes de programarla.

### 6.2 Dependencias

- Vender, Tienda y Compras necesitan Inventario. Compras también vale solo con Repuestos.
- Repuestos necesita Servicio técnico.
- Entregar una orden crea una venta por dentro. Funciona con Vender apagado.
- Al encender un módulo se encienden los que necesita, diciéndolo. Al apagar uno del que depende otro, se pregunta por los dos.

### 6.3 Perfiles

El perfil es un punto de partida al crear el negocio. Después se cambia módulo por módulo. **Los negocios actuales no tienen perfil y conservan todo encendido.**

| Módulo | Tienda de tecnología | Solo servicio técnico | Tienda de barrio | Negocio general | Pequeña empresa |
|---|:-:|:-:|:-:|:-:|:-:|
| Vender | ✓ | – | ✓ | ✓ | ✓ |
| Inventario | ✓ | – | ✓ | ✓ | ✓ |
| Tienda | ✓ | – | – | ✓ | – |
| Servicio técnico | ✓ | ✓ | – | – | – |
| Repuestos | ✓ | ✓ | – | – | – |
| Compras | ✓ | ✓ | ✓ | ✓ | ✓ |
| Gastos | ✓ | ✓ | ✓ | ✓ | ✓ |
| Fiado | ✓ | ✓ | ✓ | ✓ | ✓ |
| Campos de tecnología | ✓ | ✓ | – | – | – |

## 7. Sesión y negocio activo

1. El JWT sigue identificando **solo a la persona**. No lleva negocio, rol ni permisos: cambiarían sin que el token se entere.
2. El negocio elegido se guarda en una cookie HttpOnly del panel. No es un permiso: solo dice cuál pide.
3. Cada pestaña envía el negocio que está mostrando en `X-Business-Id`. El proxy, que hoy no reenvía cabeceras, deja pasar solo esa, y pone el de la cookie en las descargas y enlaces.
4. En **cada petición** el servidor lee en una sola consulta persona, membresía, rol, permisos ajustados y módulos. Sin caché: es una consulta por clave primaria, la misma que ya se hace hoy.
5. Sin cabecera (panel anterior) vale el negocio propio, como hoy.
6. `GET /me` devuelve además los negocios de la persona, el activo, su rol y sus permisos. El panel los usa para pintar, no para decidir.

Con un solo negocio no aparece ningún selector. Con varios, el nombre del negocio va siempre a la vista en la cabecera del panel.

**Al cambiar de negocio** se descartan las lecturas en curso, y todo lo guardado en el navegador (borrador de Vender, periodo de Inicio, planes de compatibilidades) lleva el id del negocio en su clave.

**Al iniciar sesión** se entra al último usado; si ya no sirve, al propio; si no hay ninguno, a «Crear mi negocio».

## 8. Auditoría: quién lo hizo

- El autor sale de la sesión. **Nunca** del cuerpo de la petición.
- 23 columnas de autor ya existen; hoy siempre dicen el dueño y pasan a decir la persona. Se añade `actorId` a otras 22 tablas: ventas, recibos de operación, pagos, abonos, saldos, deudas, plazos, gastos, compras, proveedores, tienda e inventario.
- La API fija el autor al empezar cada transacción (`SET LOCAL app.actor_id`) y las columnas nuevas lo toman por defecto. No depende de acordarse en cada escritura. Lo que hoy se escribe fuera de una transacción se envuelve en una.
- `business_activity` cubre lo que no deja otro rastro: pedidos, Mi negocio, tienda, miembros, permisos, módulos, exportaciones y **ver la contraseña de un equipo**.
- Lo que hace el sistema (generar los gastos fijos al abrir la pantalla) queda sin autor y con su origen.
- **Pendiente, no lo hizo A-1c** ([15.2](#152-a-1c-cómo-quedó)): la pantalla dirá «Vendió Ana» en ventas, órdenes, compras y gastos, y tendrá una lista «Actividad» para quien tenga el permiso. Las filas sin autor mostrarán al dueño, sin adornos.
- En los recibos solo entra el id. Repetir una operación no cambia su autor original.

## 9. Privacidad

| Caso | Qué pasa |
|---|---|
| **Salir** o ser desactivado | Pierde el acceso. Sus acciones siguen a su nombre: son la historia del negocio. |
| **Anonimizar a un exempleado** | Lo hace el dueño con alguien ya desactivado. Se borran el nombre para mostrar y el correo de sus invitaciones; en el historial pasa a «Persona 3». Su cuenta y sus otros negocios no se tocan. |
| **Una persona cierra su cuenta** | Se desactivan sus membresías y se anonimiza su usuario, como hoy. No puede si es la última dueña de un negocio con otros miembros activos: antes nombra a otro o cierra el negocio. Si está sola, se cierran los dos, como hoy. |
| **Se cierra el negocio** | Corre la limpieza de S-3 con el id del negocio. Los miembros pierden el acceso y conservan su cuenta. Se borran las invitaciones. Quien lo cierra conserva su cuenta si está en otro negocio. |

- **Datos personales nuevos:** `business_invitations.email` y `business_members."displayName"`. Entran en `ACCOUNT_PRIVACY_STEPS`, en la siembra de `privacy-fixture.ts` y en la prueba de S-3. Una invitación vencida o revocada borra su correo a los 30 días.
- `business_activity` guarda ids. Se vuelve inmutable con su regla en `privacy_delete_ok`.
- Los empleados ven datos de clientes del negocio. Por eso, `clientes.privacidad` y las exportaciones no son de todos.
- **Pendiente de revisión jurídica**, junto con la retención de pedidos: cuánto se guarda el nombre de un exempleado.

## 10. Bloqueos, idempotencia y concurrencia

- `lockAccountForMoney(tx, businessId)` sigue siendo lo primero, con **la misma clave**. En el paso 2 toma `businesses FOR SHARE` en vez de `users`, y comprueba ahí mismo que el autor siga activo.
- El cierre toma el bloqueo, y después pedidos → catálogos → `users` → `businesses`, `FOR UPDATE`. **Primero la persona y después el negocio**: es el orden de `guard_closed_catalog_write` desde A-1a, y al revés habría interbloqueo. El orden de filas de `Agents.md` no cambia.
- Desactivar, cambiar de rol y ajustar permisos toman también ese bloqueo. Cuando responden «listo», no queda ninguna operación de dinero de esa persona a medias.
- Aceptar una invitación, nombrar dueño y cambiar permisos o módulos usan `operationId` y versión esperada.
- El permiso se mira **antes** que el recibo: quien ya no lo tiene no recupera una respuesta anterior.
- Los límites de peticiones pasan a contarse por persona cuando hay sesión.

## 11. Casos límite

| Caso | Qué pasa |
|---|---|
| El último dueño quiere salir o bajarse de rol | 409 `LAST_OWNER`: «Nombra otro dueño o cierra el negocio.» Dos dueños que salen a la vez: uno queda. |
| Invitar a alguien que **ya tiene cuenta** | Entra con ella y ve el negocio nuevo junto a los suyos. |
| Invitar a alguien que **ya es miembro** | 409 `ALREADY_MEMBER`. Si está desactivado, se ofrece reactivarlo. |
| Invitar a un correo sin cuenta | Se registra desde el enlace. Su negocio propio queda sin abrir. |
| Abre el enlace con otra cuenta | No se acepta. Dice con qué correo entrar, medio tapado («a…@gmail.com»). |
| La respuesta revela si un correo tiene cuenta | No: invitar responde igual en los dos casos. |
| Empleado desactivado con la sesión abierta | La siguiente petición responde 403. Su sesión y sus otros negocios siguen. |
| Le quitan el permiso **mientras vende** | Lo que ya se guardó, queda. La confirmación siguiente se rechaza sin cobrar nada, y el borrador se conserva para que lo termine otro. |
| Le quitan «ver costos» con la ficha abierta | Lo que ya tiene en pantalla no se puede retirar. Al recargar, desaparece. El panel refresca los permisos al notar que cambió `accessVersion`. |
| Se apaga un módulo mientras alguien lo usa | La siguiente escritura responde `MODULE_DISABLED`. Nada queda a medias. |
| Reintento de red después de perder el permiso | 403. La operación original ya quedó registrada una sola vez. |
| Dos personas editan lo mismo | Como hoy: la versión esperada avisa a la segunda. |
| Dos pestañas en negocios distintos | Cada una sigue en el suyo por la cabecera. |
| El dueño también es empleado en otro negocio | Es dueño en uno y vendedor en el otro. Los permisos no se mezclan. |
| `users.role = ADMIN` | Es de la plataforma. No abre ningún negocio. |
| Borrador de otra persona | Cualquiera con `ventas.hacer` lo ve y lo termina. La venta es de quien la confirmó. |

## 12. API nueva

| Endpoint | Permiso |
|---|---|
| `GET /me` (ampliado), `POST /me/active-business`, `POST /me/leave` | La propia persona |
| `POST /businesses` | La propia persona. Apagado hasta A-3c |
| `GET /business/members`, `PATCH /business/members/:id`, `POST …/deactivate`, `…/reactivate`, `…/anonymize` | `miembros.administrar` |
| `POST /business/members/:id/make-owner` | `negocio.cerrar` |
| `GET` y `POST /business/invitations`, `POST …/:id/resend`, `…/:id/revoke` | `miembros.administrar` |
| `POST /invitations/preview`, `POST /invitations/accept` | Quien tenga el enlace; aceptar pide sesión |
| `GET` y `PUT /business/permissions` | Leer: `miembros.administrar`. Cambiar: `permisos.ajustar` |
| `GET` y `PUT /business/modules`, `GET /business/modules/preview` | Leer: `negocio.ver`. Cambiar: `modulos.ajustar` |
| `GET /business/activity` | `actividad.ver` |
| `POST /business/close` | `negocio.cerrar` |

## 13. Plan de migración

**Los pasos 1 a 3 son A-1a:** cinco migraciones **aplicadas en producción** por el dueño el 24/12/2026 ([runbook](despliegue-a-1a.md), [vuelta atrás](sql/a-1a-vuelta.sql)). Los pasos 4 y 5 siguen siendo borradores que no se aplican: [`sql/a-1-borrador.sql`](sql/a-1-borrador.sql) y [`sql/a-1-borrador-vuelta.sql`](sql/a-1-borrador-vuelta.sql).

### 13.1 Reglas de cada paso

1. **Una transacción por paso**, con `lock_timeout` de 5 s y `statement_timeout` de 60 s. Un corte deja el paso entero sin aplicar.
2. **Primero la base y después la API.** Cada paso funciona con la API publicada en ese momento.
3. **Todos los bloqueos a la vez, sin esperar.** El paso intenta tomar todas sus tablas con `NOWAIT`. Si una está ocupada, suelta las demás, espera una décima de segundo y vuelve a intentar, hasta unos 20 s. Sin esto hubo interbloqueos con ventas en curso ([14.3](#143-con-ventas-en-curso)).
4. **Ninguna fila existente se reescribe**, salvo crear una fila de negocio y una de miembro por usuario.

### 13.2 Pasos

| Paso | Qué añade o cambia | Cómo se llena | API anterior | Volver atrás |
|---|---|---|---|---|
| **1. Negocios** | `businesses`, `business_members`. Un trigger crea el negocio de cada usuario nuevo y otro lo cierra con su cuenta | Una fila de cada por usuario, con el mismo id, en la misma transacción. Falla si las cuentas no cuadran | No se entera | Borrar las dos tablas |
| **2a. Propiedad: inventario** | 13 FK pasan de `users` a `businesses` | Nada: el id es el mismo. Se crea sin validar, se valida, se quita la antigua y la nueva hereda su nombre | Igual | Recrear las FK antiguas |
| **2b. Propiedad: ventas y Cartera** | 14 FK | Igual | Igual | Igual |
| **2c. Propiedad: el resto** | 15 FK | Igual | Igual | Igual |
| **3. El autor es un miembro** | 7 CHECK, 22 FK de autor, una FK nueva para quien archiva una variante, y 6 funciones que pasan a mirar el negocio. Un movimiento exige un autor miembro | Nada: el dueño ya es miembro | Igual: el autor sigue siendo el dueño | Recrear CHECK, FK y funciones, **mientras no haya autores distintos del dueño** |
| **4. Autor donde faltaba** | `actorId` nulo en 22 tablas, con su valor por defecto, y `business_activity` | Vacío: lo anterior fue el dueño | Igual: queda vacío | Quitar las columnas. **Se pierde quién hizo cada cosa** desde entonces |
| **5. Invitaciones, permisos y módulos** | Tres tablas y columnas de `businesses`, y el nombre para mostrar | Vacío: todo encendido y permisos por defecto | No se entera | Borrar tablas y columnas |

Los pasos 2a, 2b y 2c van separados para que cada uno bloquee menos tablas.

**A-1a añadió al borrador** la protección del último dueño, la de no borrar ni reabrir un negocio y la de no borrar ni mover a un miembro. **A-1c añadió** la inmutabilidad de `business_activity`. **Al borrador del paso 5 le falta** el correo de las invitaciones y el nombre para mostrar en las funciones de privacidad.

### 13.3 Orden con el código

| Orden | Despliegue | Volver atrás |
|---|---|---|
| 1 (A-1a) | Pasos 1, 2a, 2b, 2c y 3, el mismo día y con la API publicada. Después, la API de `a-1`, que solo lee el nombre del autor por la tabla nueva | Publicar la API anterior. La base puede quedarse; si hace falta, SQL de vuelta, del 3 al 1 |
| 2 (A-1b) | API que lee el negocio y escribe el autor. Cada quien sigue solo | Publicar la API anterior |
| 3 (A-1c) | Paso 4 y después la API que lo usa | Publicar la API anterior; las columnas pueden quedarse |
| 4 | API con permisos en los 285 endpoints. Todos son dueños: nadie nota nada | Igual |
| 5 | Paso 5 y después la API y las pantallas, con el **interruptor de miembros apagado** | Igual |
| 6 | Encender el interruptor para el negocio del dueño, y luego para todos | Apagarlo |

**Consultas ya preparadas.** Al añadir columnas (paso 4), PostgreSQL rechaza una consulta preparada que pida `SELECT *` de esa tabla en una conexión abierta. La API no tiene ninguna: Prisma nombra sus columnas, y sus siete `SELECT *` leen subconsultas con columnas fijas. El runbook lo vuelve a comprobar.

**Punto sin retorno.** Mientras cada negocio tenga una sola persona, se puede volver a cualquier versión. Deja de ser cierto cuando:
- **Un empleado escribe algo.** La API anterior sigue funcionando para el dueño, y el empleado vería solo su negocio vacío. No hay fuga, pero el paso 3 ya no se puede deshacer.
- **Se crea un segundo negocio o se cambia de dueño.** La API anterior no sabe llegar al segundo negocio y **le devolvería el acceso al dueño que se fue**. Por eso estas dos acciones van al final (A-3c), con su propio interruptor.

### 13.4 Si algo sale mal

- **Se cae la conexión a mitad** (lo que pasó con M-1): el paso se revierte entero. Prisma lo deja marcado como fallido y se niega a seguir (`P3009`). Se comprueba con la consulta previa que no quedó nada, se ejecuta `migrate resolve --rolled-back <migración>` y se vuelve a aplicar. Ensayado en los dos casos.
- **Prisma muestra un error que confunde:** cuando el paso falla por un bloqueo, dice «current transaction is aborted», no la causa. La causa está en el registro del servidor. Cada runbook lo dirá.
- Los pasos se aplican por la **conexión directa**, no por el pooler. El dueño comprueba cuál usa su runbook antes de empezar.
- Antes de cada paso: copia B-1 verificada. Después: la huella, con los mismos totales de dinero y existencias.

### 13.5 Tiempos

Menos de 1 segundo por paso con los datos de hoy y también con cien veces más ([14.2](#142-tiempos)). Con una ventana de 10 minutos en horas quietas sobra. No hace falta apagar la app.

## 14. Ensayo local

PostgreSQL 17 desechable en este computador, el 23/12/2026. **Nada de esto se midió en producción:** Supabase tiene red de por medio y otra máquina.

### 14.1 Datos

Sembrados con la API real: 801 variantes, 120 ventas (24 fiadas), 12 abonos, 40 gastos, 25 compras, 5 pagos a proveedores, 15 órdenes de servicio, 20 IMEI y 60 clientes, más una segunda cuenta pequeña. Para la prueba grande, eso mismo por cien: 200 cuentas, 123.400 movimientos y 484.000 filas.

### 14.2 Tiempos

En milisegundos, de principio a fin y sin tráfico. Unos 250 son arrancar el programa que lo ejecuta.

| Paso | Como producción | Por cien | Tablas que quedan cerradas a lecturas ese instante |
|---|---|---|---|
| 1. Negocios | 326–472 | 456–487 | `users` |
| 2a. Inventario | 365–432 | 589–597 | `users` y 13 más |
| 2b. Ventas y Cartera | 370–402 | 531–578 | `users` y 14 más |
| 2c. El resto | 407–440 | 424–498 | `users` y 15 más |
| 3. El autor es un miembro | 450–508 | 486–525 | `users` y 17 más |
| 4. Autor donde faltaba | 460–472 | 473–544 | 22, sin `users` |
| 5. Invitaciones, permisos y módulos | 264–275 | 317–380 | Solo las nuevas |
| **Los siete** | **2,8–2,9 s** | **3,3–3,5 s** | |
| Alternativa descartada | 0,6 s | 48 s | Las 64 |

Aplicar las 64 migraciones actuales en una base vacía tarda unos 3 s.

### 14.3 Con ventas en curso

La API de `main` con tres sesiones a la vez (listas de ventas, Inicio y ventas nuevas) mientras se aplicaban los siete pasos:

| Forma de bloquear | Pasos completos | Errores que vería un cliente |
|---|---|---|
| Tabla por tabla, según se necesitan | 2 de 5 ensayos cortados por interbloqueo | Sí: ventas con error 500 |
| Todas al principio, esperando | 3 de 4 ensayos cortados | Sí |
| **Todas a la vez sin esperar, con reintento** (la elegida) | **42 de 42 pasos, en 6 ensayos** | **Ninguno.** La respuesta más lenta fue de 0,7 s |

Con ese tráfico, el paso más lento tardó 4,6 s, casi todo esperando un hueco.

### 14.4 Cortes

| Prueba | Resultado |
|---|---|
| Otra transacción tiene ocupada una tabla | El paso falla por tiempo, no deja nada y se reintenta bien |
| Se corta la conexión a mitad del paso 2b | Se conservan los pasos 1 y 2a, el 2b queda sin rastro, y el reintento termina los demás |
| Volver atrás, del paso 5 al 1 | Entre 0,4 y 0,9 s cada uno. El esquema queda idéntico al de partida |

### 14.5 Aislamiento y compatibilidad

**Las 69 suites de PostgreSQL de la API de hoy, sobre la base con el borrador:**

| Resultado | Suites |
|---|---|
| Pasan | 58 en la tanda completa y 5 más al repetirlas a solas (fallos de carga ya anotados en T-3) |
| Pasan al completar la copia de ensayo, que no traía `sharp` ni un repositorio de Git | 2: `migrate-photos` y `backup` |
| Pasan al adaptar la prueba, no la API | 3: `platform-metrics` borra usuarios, que ahora tienen negocio; `c-2` y `c-7b` comparan filas enteras y ven la columna `actorId` |
| Pasa sin el tope de tiempo | 1: `inventory-import`, explicada abajo |

En las 12 suites que comparan la base con `schema.prisma`, esa comparación se quitó: el borrador no cambia `schema.prisma`, así que la diferencia es segura. A-1a tiene que dejarla en cero. Después de la tanda, el borrador ganó dos retoques (las FK conservan su nombre y el nombre para mostrar) y se repitieron ocho suites: ventas, compras, pagos a proveedores, cobros del taller, bloqueos, privacidad, `c-2` y `c-7b`. Las ocho pasan.

**Velocidad:**

| Prueba | Hoy | Con el borrador |
|---|---|---|
| Uso normal: 796 peticiones de ventas, compras, abonos y órdenes | 35,6 y 36,3 s | 36,5 y 37,4 s |
| Caso extremo: importar 200 filas con 30 modelos cada una (6.000 compatibilidades) | 18,9 y 19,6 s | 22,0 y 23,2 s |

El caso extremo se hace **un 17 % más lento**. La causa probable, sin aislar, es que cada compatibilidad guarda hasta tres autores y la base comprueba cada uno contra los miembros. La prueba tiene un tope de 20 s, que hoy pasa rozando en este computador. A-1b lo mide de nuevo y, si hace falta, parte el lote en más pedazos.


- **API de hoy sobre la base nueva:** 15 lecturas de dos cuentas, sin un solo id en común. Registrarse crea el negocio. Cerrar la cuenta cierra el negocio, y la limpieza de privacidad corre completa sin tocar al otro.
- **Un segundo negocio con id propio**, con una copia de la API adaptada: una empleada registró 8 ventas, 2 fiadas, abonos, compras, gastos y órdenes. Todas las filas comprobadas, también los 41 movimientos, quedaron a su nombre.
- **Diez listas de tres negocios**, sin un id en común, ni siquiera para quien es miembro de dos.
- La base rechazó: una venta con el cliente de otro negocio, un autor que no es miembro, una fila de un negocio inexistente y borrar a un miembro con historial.
- Una empleada desactivada recibió 403 en la petición siguiente y siguió entrando a su propio negocio.
- **Hueco encontrado y corregido en el borrador:** la base aceptaba un movimiento de inventario con un autor de fuera, porque esa tabla no tiene dueño.

**Sin probar:** la red y el pooler de Supabase, y las pantallas. Eso es de cada fase.

### 14.6 A-1a con las migraciones reales (24/12/2026)

Mismo computador y mismos datos de la 14.1. Lo que sigue reemplaza las medidas del borrador para los pasos 1 a 3.

| Prueba | Resultado |
|---|---|
| Sin tráfico, datos como producción (3 veces) | 2,0 a 2,1 s las cinco, con el arranque de Prisma. Cada paso, entre 41 y 112 ms |
| Sin tráfico, cien veces los datos | 2,2 s. Cada paso, entre 78 y 163 ms |
| Con tres cajas vendiendo cada medio segundo, sobre la API publicada (5 veces) | 2,4 a 2,7 s. Cada paso, hasta 0,4 s esperando un hueco. **Ninguna venta con error**; la respuesta más lenta, 0,13 s |
| Con tres cajas **sin ninguna pausa** (3 veces) | Dos veces terminó, en 8,1 y 8,5 s. Una vez no hubo hueco en 20 s: `A1_TABLAS_OCUPADAS`, ese paso quedó sin aplicar. En las tres, ninguna venta falló por la migración |
| Conexión cortada en cada uno de los cinco pasos | Los anteriores quedan puestos y el cortado, sin rastro. Prisma dice `P3009`, se marca como revertida y el reintento termina en 1,7 a 1,9 s. Misma huella las cinco veces |
| Cifras antes y después | 162 respuestas de Inicio, Inventario, Cartera, Compras y Servicio técnico (146 con datos), de dos cuentas: idénticas byte a byte entre la API publicada antes de migrar, la misma después y la API de `a-1` |
| Volver atrás y aplicar otra vez | Las reglas de la base quedan idénticas a las de partida y ninguna fila cambia |
| Importar 200 filas con 30 modelos cada una | 16,0 s sin la migración; 15,8 s la API publicada y 16,3 s la de `a-1` con ella. **El 17 % más lento que midió A-0 no se repite** |

Aislamiento entre dos cuentas en las 285 rutas y compatibilidad: [runbook, Ensayos](despliegue-a-1a.md#ensayos-locales).

## 15. Fases

Cada fase se publica sola y funciona con la otra mitad anterior.

### A-1: negocio y autor (nadie nota nada)

| Fase | Contenido | Migración |
|---|---|---|
| **A-1a** (hecha en `a-1`, 24/12/2026) | Pasos 1, 2a, 2b, 2c y 3, con runbook, consulta previa, SQL de vuelta y prueba de migración. Modelos de Prisma. Cierre de cuenta y copia de seguridad. Suite de aislamiento entre dos cuentas en las 285 rutas | Sí (5) |
| **A-1b** (en `main`, 24/12/2026) | La API resuelve negocio y persona en cada petición. Bloqueos y cierre miran el negocio. Las 96 escrituras de autor usan a la persona. Suite nueva con un miembro de dos negocios, otro desactivado y una persona ajena ([15.1](#151-a-1b-cómo-quedó)) | No |
| **A-1c** (en `main`, 24/12/2026, migración aplicada) | Paso 4: autor en las 22 tablas y actividad, sin cambios visibles ([15.2](#152-a-1c-cómo-quedó)) | Sí (1) |

**Lo que recibió A-1b de A-1a** (hecho). La base ya aceptaba que el autor sea cualquier miembro del negocio de la fila, y rechazaba a los demás. La API todavía no: tomaba como negocio el id del usuario de la sesión y como autor al mismo usuario. A-1b tenía que:

1. Resolver en `auth.middleware.ts` la persona y su negocio activo, y pasar los dos por separado a los servicios.
2. Cambiar `lockAccountForMoney` para que tome `businesses FOR SHARE` con la misma clave, y el cierre para que siga el orden de la [sección 10](#10-bloqueos-idempotencia-y-concurrencia).
3. Medir de nuevo la importación de Excel grande ([14.6](#146-a-1a-con-las-migraciones-reales-24122026)).

#### 15.1 A-1b: cómo quedó

- **Sesión.** Una sola consulta, como antes, lee a la persona y si puede trabajar en el negocio pedido. El negocio llega en `X-Business-Id`; sin cabecera es el propio. El panel todavía no la envía (eso es A-2), así que hoy todos siguen en el suyo.
- **Respuestas.** Sin membresía, desactivado, negocio cerrado o cabecera inválida: 403 `BUSINESS_UNAVAILABLE`. Nunca 401. `/me`, `/auth` y `/admin` son de la persona e ignoran la cabecera.
- **Autor.** `inBusiness` entrega el negocio y anota quién actúa; `authorIn` da la persona al escribir. Firmar en un negocio distinto al de la petición es un error, y además lo rechaza la base.
- **Bloqueos.** Misma clave. El segundo paso toma, `FOR SHARE`, el negocio abierto y la membresía activa. A quien desactivan mientras su petición espera, se le rechaza.
- **Cierre de cuenta.** Toma el bloqueo de todos los negocios de la persona, por id, y la desactiva en los demás. Responde 409 si en su propio negocio trabaja alguien más (`BUSINESS_HAS_MEMBERS`) o si es la última dueña de otro (`LAST_OWNER`). **Es más estricto que la [sección 9](#9-privacidad):** pide resolverlo también cuando el negocio propio tiene otro dueño, o cuando está sola en un negocio adicional. Hoy nadie puede llegar a esos casos; A-2c decide cómo se separa cerrar el negocio de cerrar la cuenta.
- **Medidas.** 162 respuestas de Inicio, Inventario, Cartera, Compras y Servicio técnico, de dos cuentas: idénticas byte a byte a las de la API publicada. Importar 200 filas con 30 modelos: 15,4 s, frente a 15,3 s.
- **Necesita las migraciones de A-1a**, ya aplicadas en producción.
- **Queda para A-2:** enviar la cabecera desde el panel, roles y permisos, `/me` con los negocios y el límite de peticiones por persona. Las métricas de `/admin` siguen contando usuarios, no negocios.

#### 15.2 A-1c: cómo quedó

- **Autor.** El bloqueo del negocio, que ya tomaba toda escritura de las 22 tablas, anota en la misma consulta quién actúa (`app.actor_id`, solo para esa transacción). La base lo pone en `actorId` con la función `app_actor_id()`. No hay ninguna consulta más ni hay que acordarse en cada escritura.
- **Vacío** significa anterior a A-1c, escrito por la API anterior o hecho por el sistema. Los pagos programados que se generan al abrir la pantalla quedan sin autor a propósito; su origen es la plantilla y la fecha.
- **Actividad.** `business_activity` guarda lo que no dejaba otro rastro: cambiar el estado de un pedido, anonimizarlo o eliminarlo; editar el catálogo y sus portadas; crear, editar, archivar y reactivar clientes; las rutas antiguas de Inventario; aplicar o cancelar un lote; exportar; y cambiar los ajustes de Cartera. Ver la contraseña de un equipo, Mi negocio y la tienda ya dejaban su rastro, ahora con autor.
- **Inmutable.** No se edita, ni se borra, ni se vacía la tabla. Solo la limpieza de privacidad de un negocio cerrado la borra. Guarda ids y nombres fijos, y la base rechaza cualquier texto.
- **Nada visible.** Ninguna respuesta cambia: la API nunca lee `actorId` si no se pide. **«Vendió Ana» y la lista «Actividad» quedan para una fase posterior**, porque el encargo de A-1c fue una app idéntica y hoy todos los negocios tienen una sola persona. Encajan en A-2d, junto a «Personas».
- **Prueba con dos personas.** Un miembro que no es el dueño hace una jornada completa por la API y escribe las **47 columnas de autor**, también las 9 que A-1b no ensayó. Todas quedan a su nombre.
- **Ensayos y medidas:** [runbook](despliegue-a-1c.md#ensayos-locales).

**Lo que recibe A-2.** El paso 5 en [borrador](sql/a-1-borrador.sql), probado.

### A-2: roles, permisos y personas

| Fase | Contenido | Migración |
|---|---|---|
| A-2a | Permiso declarado en cada endpoint, rechazo por defecto y prueba que los recorre todos con los seis roles. Límite de peticiones por persona | No |
| A-2b | Ocultar costos y utilidad, con la prueba de valores secretos. Permisos que dependen del contenido: rebaja, fiado, stock y costo | No |
| A-2c | Paso 5. Invitaciones, miembros, salir, cerrar negocio frente a cerrar cuenta y anonimizar a un exempleado. API con el interruptor apagado | Sí (1) |
| A-2d | Pantallas: «Personas», aceptar la invitación, selector de negocio, menú según permisos y ajuste de los seis sensibles, por rol. Se enciende primero solo en el negocio del dueño | No |

### A-3: módulos y perfiles

| Fase | Contenido | Migración |
|---|---|---|
| A-3a | La API hace cumplir los módulos, con dependencias y lista de pendientes, que impiden apagar (6.1). Tienda pública incluida | No |
| A-3b | Pantalla de módulos; menú, Inicio y búsqueda según lo encendido | No |
| A-3c | Perfiles al crear un negocio, segundo negocio y cambio de dueño (punto sin retorno, con su interruptor) | Tal vez: solo si hace falta un dato del perfil |

La más grande y delicada es A-2b, porque toca 45 archivos. Si crece, se parte por módulo: primero Inventario y Ventas, después el resto. **No se invita a nadie antes de terminarla.**

## 16. Criterios de salida

- Una cuenta de hoy no nota ningún cambio, ni en datos ni en pantallas, y su huella es la misma.
- Los 285 endpoints, y los nuevos, tienen permiso, y una prueba lo exige.
- Ningún dato de un negocio llega a otro, ni por la API ni por la base.
- Ningún costo llega a quien no puede verlo, en ninguna respuesta ni archivo.
- Toda escritura nueva dice qué persona la hizo.
- Desactivar a alguien vale desde su siguiente petición.
- Apagar y volver a encender cada módulo deja los datos iguales.
- Cerrar un negocio, cerrar una cuenta y anonimizar a un exempleado limpian lo suyo y nada más.

## 17. Fuera de este bloque

- Roles libres o permisos por sucursal.
- Turnos, cierre de caja por cajero, comisiones y metas.
- Planes de pago o límite de empleados.
- Mover datos de un negocio a otro o unir dos negocios.
- Autorización en el momento («pide la clave del dueño para rebajar»).
- Aprobación de acciones por un segundo miembro.

## 18. Respuestas del dueño

Dadas el 24/12/2026. Las tres están aplicadas en las secciones 2.1, 5, 6 y el Anexo A.

| Pregunta | Respuesta | Dónde queda |
|---|---|---|
| P1. ¿El técnico puede entregar y cobrar? | **1b.** Por defecto no. El dueño puede darle el permiso sensible «Cobrar al entregar». | D8; `servicio.cobrar` pasa a ser el sexto permiso sensible |
| P2. ¿Los permisos sensibles se ajustan por rol o por persona? | **2a.** Por rol. | D9; `business_role_permissions` guarda rol y permiso, sin persona |
| P3. ¿Se puede apagar un módulo con cosas pendientes? | **3a.** No. La app muestra la lista de pendientes con enlaces para cerrarlos. | D10; tabla de pendientes en 6.1 y 409 `MODULE_HAS_PENDING` |

## Anexo A. Matriz rol × endpoint

285 endpoints, leídos de la API de `main` el 23/12/2026. Todas las rutas van bajo `/api`, salvo `/`.
D dueño, A administrador, V vendedor, T técnico, I inventario, C contador. ✓ sí, – no, · no depende del rol. La nota indica un permiso adicional según el contenido.
Son los valores por defecto: los seis sensibles se ajustan, y el cambio arrastra a sus endpoints.

### Públicos y de cuenta (22)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/` | público | — | · | · | · | · | · | · |  |
| GET `/health` | público | — | · | · | · | · | · | · |  |
| POST `/auth/register` | sin sesión | — | · | · | · | · | · | · |  |
| POST `/auth/login` | sin sesión | — | · | · | · | · | · | · |  |
| POST `/auth/google` | sin sesión | — | · | · | · | · | · | · |  |
| POST `/auth/google/link` | cuenta | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/auth/close/preview` | cuenta | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Desde A-2c separa cerrar la cuenta de cerrar el negocio |
| POST `/auth/close` | cuenta | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Desde A-2c separa cerrar la cuenta de cerrar el negocio |
| POST `/auth/verification/request` | cuenta | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/auth/password/forgot` | sin sesión | — | · | · | · | · | · | · |  |
| POST `/auth/verification/confirm` | sin sesión | — | · | · | · | · | · | · |  |
| POST `/auth/password/reset` | sin sesión | — | · | · | · | · | · | · |  |
| GET `/me` | cuenta | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/admin/access` | plataforma | — | · | · | · | · | · | · |  |
| GET `/admin/metrics` | plataforma | — | · | · | · | · | · | · |  |
| GET `/admin/storage/orphans` | plataforma | — | · | · | · | · | · | · |  |
| POST `/admin/storage/orphans/delete` | plataforma | — | · | · | · | · | · | · |  |
| GET `/public/catalogs/:publicId` | público | Tienda | · | · | · | · | · | · |  |
| GET `/public/catalogs/:publicId/products/:productId` | público | Tienda | · | · | · | · | · | · |  |
| GET `/public/catalogs/:publicId/orders/:orderId/quotation.pdf` | público | — | · | · | · | · | · | · | El PDF ya entregado sigue abriendo con la Tienda apagada |
| POST `/public/catalogs/:publicId/quote` | público | Tienda | · | · | · | · | · | · |  |
| POST `/public/catalogs/:publicId/orders` | público | Tienda | · | · | · | · | · | · |  |

### Inicio, negocio y tienda (26)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/dashboard/summary` | `inicio.ver` | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Cada cifra según `costos.ver`, `reportes.ver`, `fiado.ver`… |
| GET `/catalogs` | `negocio.ver` | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | La usa el panel para validar la sesión |
| PUT `/catalogs/:id` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/catalogs/:id/deletion-preview` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| POST `/catalogs/:id/delete-permanently` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/catalogs/:id/banners` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| PUT `/catalogs/:id/banners/order` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| POST `/catalogs/:id/banners` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| PUT `/catalogs/:id/banners/:bannerId` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| DELETE `/catalogs/:id/banners/:bannerId` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/store` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| POST `/store` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/store/link` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| PUT `/store/publication` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/store/products` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| GET `/store/featured` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| PUT `/store/featured` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/store/categories` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| PUT `/store/categories` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/store/preview` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| GET `/store/brand` | `tienda.ver` | Tienda | ✓ | ✓ | ✓ | – | ✓ | ✓ |  |
| PUT `/store/brand` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/business-profile` | `negocio.ver` | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| PUT `/business-profile` | `negocio.editar` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/business-profile/logo` | `negocio.editar` | — | ✓ | ✓ | – | – | – | – |  |
| DELETE `/business-profile/logo` | `negocio.editar` | — | ✓ | ✓ | – | – | – | – |  |

### Pedidos y clientes (28)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/customers/:id/credit` | `fiado.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| POST `/customers/:id/credit/refunds` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/customers/:id/credit/refunds/:entryId/void` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| GET `/customers/:id/receivables` | `fiado.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| POST `/customers/:id/receipts` | `fiado.cobrar` | — | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/customers/:id/receipts/:receiptId/void` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/customers/:id/credit/apply` | `fiado.cobrar` | — | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/customers/:id/opening-debts` | `fiado.administrar` | Fiado | ✓ | ✓ | – | – | – | – |  |
| POST `/customers/:id/opening-debts/:debtId/void` | `fiado.administrar` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/customers/:id/opening-debts/:debtId/due-date` | `fiado.administrar` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/customers` | `clientes.editar` | — | ✓ | ✓ | ✓ | ✓ | – | – |  |
| GET `/customers` | `clientes.ver` | — | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| GET `/customers/:id/sales` | `ventas.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| GET `/customers/:id/anonymization` | `clientes.privacidad` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/customers/:id/anonymize` | `clientes.privacidad` | — | ✓ | ✓ | – | – | – | – |  |
| GET `/customers/:id` | `clientes.ver` | — | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| PATCH `/customers/:id` | `clientes.editar` | — | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/customers/:id/archive` | `clientes.editar` | — | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/customers/:id/reactivate` | `clientes.editar` | — | ✓ | ✓ | ✓ | ✓ | – | – |  |
| DELETE `/customers/:id` | `clientes.privacidad` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/orders/:orderId/customer-preview` | `pedidos.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| POST `/orders/:orderId/customer-confirm` | `pedidos.gestionar` | — | ✓ | ✓ | ✓ | – | – | – |  |
| GET `/orders/:orderId/customer-matches` | `pedidos.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| GET `/orders/catalog/:catalogId` | `pedidos.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| PATCH `/orders/:orderId` | `pedidos.gestionar` | — | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/orders/:orderId/convert-to-sale` | `ventas.hacer` | Vender | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/orders/:orderId/anonymize` | `clientes.privacidad` | — | ✓ | ✓ | – | – | – | – |  |
| DELETE `/orders/:orderId` | `clientes.privacidad` | — | ✓ | ✓ | – | – | – | – |  |

### Ventas y Cartera (23)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/sales` | `ventas.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| GET `/sales/:id` | `ventas.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| POST `/sales` | `ventas.hacer` | Vender | ✓ | ✓ | ✓ | – | – | – |  |
| PATCH `/sales/:id` | `ventas.hacer` | Vender | ✓ | ✓ | ✓ | – | – | – | Con precio menor, `ventas.rebajar` |
| POST `/sales/:id/confirm` | `ventas.hacer` | Vender | ✓ | ✓ | ✓ | – | – | – | Con fiado, `fiado.cobrar` y su módulo |
| POST `/sales/:id/deliver` | `ventas.hacer` | — | ✓ | ✓ | ✓ | – | – | – | Entregar lo ya vendido sigue con Vender apagado. Con fiado, `fiado.cobrar` y su módulo |
| POST `/sales/:id/cancel` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/sales/:id/returns` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/sales/:id/payments` | `ventas.hacer` | — | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/sales/:id/payments/:entryId/void` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/sales/:id/payments/:entryId/replace` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/sales/:id/customer` | `ventas.hacer` | — | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/sales/:id/refunds` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/sales/:id/claims` | `ventas.hacer` | — | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/sales/:id/claims/:claimId/exchange` | `ventas.anular` | — | ✓ | ✓ | – | – | – | – |  |
| POST `/sales/:id/claims/:claimId/reject` | `ventas.hacer` | — | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/sales/:id/claims/:claimId/close` | `ventas.hacer` | — | ✓ | ✓ | ✓ | – | – | – |  |
| GET `/receivables` | `fiado.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| GET `/receivables/summary` | `fiado.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| GET `/receivables/settings` | `fiado.ver` | — | ✓ | ✓ | ✓ | – | – | ✓ |  |
| PUT `/receivables/settings` | `fiado.administrar` | Fiado | ✓ | ✓ | – | – | – | – |  |
| POST `/sales/:id/due-date` | `fiado.administrar` | — | ✓ | ✓ | – | – | – | – |  |
| PATCH `/sales/:id/payment-terms` | `fiado.administrar` | — | ✓ | ✓ | – | – | – | – |  |

### Inventario (86)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/inventory/items/:id/compatibilities` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/items/:id/compatibilities` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| PATCH `/inventory/items/:id/compatibilities/:compatibilityId` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/items/:id/compatibility-events` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/variants/:id/suppliers` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| GET `/inventory/imports` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/imports/template` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/imports/export` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – | El archivo lleva costos: pide también `costos.ver` |
| GET `/inventory/imports/previous-sheet` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/imports/:id/pending` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/imports/preview` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/imports/:id/review` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/imports/:id/parts/:part/apply` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/imports/:id/discard` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/categories` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/categories` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PUT `/inventory/categories/order` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PATCH `/inventory/categories/:id` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/categories/:id/delete` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/products` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Con Inventario apagado sigue si Repuestos está encendido |
| POST `/inventory/products` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – | Con stock inicial, `inventario.ajustar`; con costo, `costos.ver` |
| POST `/inventory/products/quick` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – | Con stock inicial, `inventario.ajustar`; con costo, `costos.ver` |
| POST `/inventory/skus/suggest` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/products/store-visibility` | `tienda.editar` | Tienda | ✓ | ✓ | – | – | – | – |  |
| GET `/inventory/products/:id` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Con Inventario apagado sigue si Repuestos está encendido |
| PATCH `/inventory/products/:id` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/products/:id/archive` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/products/:id/internal-use` | `inventario.ajustar` | Repuestos | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/variants/:id/part-entries` | `inventario.ajustar` | Repuestos | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/products/:id/variants` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – | Con stock inicial, `inventario.ajustar`; con costo, `costos.ver` |
| POST `/inventory/products/:id/variants/bulk` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – | Con stock inicial, `inventario.ajustar`; con costo, `costos.ver` |
| POST `/inventory/products/:id/group` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/variants/:id/buckets` | `inventario.ajustar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/variants/:id/removal` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/variants/:id/remove` | `inventario.ajustar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/variants/:id/reactivate` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PATCH `/inventory/variants/:id` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – | Con costo, `costos.ver` |
| PUT `/inventory/variants/:id/offer` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/variants/:id/offer/remove` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/summary` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/device-models/suggest` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/device-models/resolve` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/compatibilities/candidates` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/compatibilities/own-model-check` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/compatibilities/own-model` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/compatibilities` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/compatibilities/remove` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/variants/:id/compatibilities/remove` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/variants/:id/compatibilities/history` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/search` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Con Inventario apagado sigue si Repuestos está encendido |
| POST `/inventory/prices` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/products/:id/convert` | `inventario.ajustar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/variants/:id/units` | `inventario.ajustar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/variants/:id/units` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/units/lookup` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/units/:id` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/products/:id/images` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PUT `/inventory/products/:id/images/order` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/products/:id/images/:imageId/primary` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/products/:id/images/:imageId/impact` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/products/:id/images/:imageId/delete` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/variants/:id/images` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/inventory/variants/:id/images/:imageId/impact` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/variants/:id/images/:imageId/delete` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/variants/:id/images/:imageId/promote` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/batches` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/batches` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PATCH `/inventory/batches/:id/rows` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/batches/:id` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/batches/:id/rows` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/batches/:id/preview` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/batches/:id/apply` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/inventory/batches/:id/cancel` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PATCH `/inventory/items/:id` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PUT `/inventory/items/:id/commercial-terms` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – | Con costo, `costos.ver` |
| GET `/inventory/items/:id/commercial-terms` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Pide también `costos.ver` |
| GET `/inventory/export` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – | El archivo lleva costos: pide también `costos.ver` |
| GET `/inventory/batches/:id/report` | `inventario.excel` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/items/:id/images` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/items/:id/images` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| PATCH `/inventory/images/:id/primary` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| DELETE `/inventory/images/:id` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/inventory/items` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/items` | `inventario.editar` | Inventario | ✓ | ✓ | – | – | ✓ | – | Con stock inicial, `inventario.ajustar`; con costo, `costos.ver` |
| GET `/inventory/items/:id/movements` | `inventario.ver` | Inventario | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/inventory/items/:id/movements` | `inventario.ajustar` | Inventario | ✓ | ✓ | – | – | ✓ | – |  |

### Marcas y modelos (10)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/device-brands` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/device-brands` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/device-brands/:id` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/device-brands/:id/names` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/device-brands/:id/names` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/device-models` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/device-models` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/device-models/:id` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| GET `/device-models/:id/names` | `inventario.ver` | Tecnología | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| POST `/device-models/:id/names` | `inventario.editar` | Tecnología | ✓ | ✓ | – | – | ✓ | – |  |

### Servicio técnico (42)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/service-settings` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| PUT `/service-settings` | `servicio.ajustes` | Servicio | ✓ | ✓ | – | – | – | – |  |
| GET `/service-orders` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| GET `/service-orders/summary` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| POST `/service-orders` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| GET `/service-orders/:id` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| GET `/service-orders/:id/receipt` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| GET `/service-orders/:id/delivery-receipt` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| POST `/service-orders/:id/diagnose` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/start` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/not-repairable` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/ready` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/quote` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/approve` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/service-orders/:id/reject` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/service-orders/:id/cancel` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/service-orders/:id/price` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – | Bajarlo, `ventas.rebajar` |
| POST `/service-orders/:id/intake` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/service-orders/quick-sale` | `servicio.cobrar` | Servicio | ✓ | ✓ | ✓ | – | – | – | Con rebaja, `ventas.rebajar` |
| POST `/service-orders/:id/deliver` | `servicio.cobrar` | Servicio | ✓ | ✓ | ✓ | – | – | – | Con fiado, `fiado.cobrar` y su módulo |
| POST `/service-orders/:id/device` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/service-orders/:id/advances` | `servicio.cobrar` | Servicio | ✓ | ✓ | ✓ | – | – | – |  |
| POST `/service-orders/:id/advances/:entryId/void` | `ventas.anular` | Servicio | ✓ | ✓ | – | – | – | – |  |
| POST `/service-orders/:id/notes` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| GET `/service-orders/:id/part-options` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| POST `/service-orders/:id/parts` | `servicio.reparar` | Repuestos | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/parts/:costId/return` | `servicio.reparar` | Repuestos | ✓ | ✓ | – | ✓ | – | – |  |
| GET `/service-orders/:id/product-options` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| POST `/service-orders/:id/products` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/products/:costId/return` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/colleague` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/colleague/return` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/colleague/:costId/cost` | `servicio.reparar` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/reminders` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/service-orders/:id/abandon` | `servicio.ajustes` | Servicio | ✓ | ✓ | – | – | – | – |  |
| GET `/service-orders/:id/stock-options` | `servicio.ver` | Servicio | ✓ | ✓ | ✓ | ✓ | – | ✓ |  |
| POST `/service-orders/:id/stock` | `servicio.ajustes` | Servicio | ✓ | ✓ | – | – | – | – |  |
| PUT `/service-orders/:id/unlock` | `servicio.clave` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/unlock/delete` | `servicio.clave` | Servicio | ✓ | ✓ | – | ✓ | – | – |  |
| POST `/service-orders/:id/unlock/view` | `servicio.clave` | Servicio | ✓ | ✓ | – | ✓ | – | – | Verla queda en la actividad |
| POST `/service-orders/:id/photos` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |
| POST `/service-orders/:id/photos/:photoId/delete` | `servicio.recibir` | Servicio | ✓ | ✓ | ✓ | ✓ | – | – |  |

### Compras y proveedores (23)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/suppliers` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| POST `/suppliers` | `compras.registrar` | Compras | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/suppliers/:id` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| PATCH `/suppliers/:id` | `compras.registrar` | Compras | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/suppliers/:id/deactivate` | `compras.registrar` | Compras | ✓ | ✓ | – | – | ✓ | – |  |
| POST `/suppliers/:id/reactivate` | `compras.registrar` | Compras | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/payables` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| GET `/suppliers/:id/payables` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| POST `/suppliers/:id/opening-debts` | `compras.pagar` | Compras | ✓ | ✓ | – | – | – | – |  |
| POST `/suppliers/:id/payments` | `compras.pagar` | Compras | ✓ | ✓ | – | – | – | – |  |
| POST `/suppliers/:id/payments/:paymentId/reverse` | `compras.anular` | Compras | ✓ | ✓ | – | – | – | – |  |
| POST `/suppliers/:id/opening-debts/:debtId/void` | `compras.anular` | Compras | ✓ | ✓ | – | – | – | – |  |
| GET `/purchases` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| POST `/purchases` | `compras.registrar` | Compras | ✓ | ✓ | – | – | ✓ | – | Con pago al contado, también `compras.pagar` |
| GET `/purchases/:id` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| GET `/purchases/:id/void-preview` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| POST `/purchases/:id/void` | `compras.anular` | Compras | ✓ | ✓ | – | – | – | – |  |
| GET `/supplier-returns` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| GET `/supplier-returns/options` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| POST `/supplier-returns/preview` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| POST `/supplier-returns` | `compras.registrar` | Compras | ✓ | ✓ | – | – | ✓ | – |  |
| GET `/supplier-returns/:id` | `compras.ver` | Compras | ✓ | ✓ | – | – | ✓ | ✓ |  |
| POST `/supplier-returns/:id/reverse` | `compras.anular` | Compras | ✓ | ✓ | – | – | – | – |  |

### Gastos (25)

| Endpoint | Permiso | Módulo | D | A | V | T | I | C | Nota |
|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|---|
| GET `/expense-categories` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ |  |
| POST `/expense-categories/seed` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expense-categories` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| PATCH `/expense-categories/:id` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expense-categories/:id/archive` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expense-categories/:id/reactivate` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expenses/scheduled/sync` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ | La escritura la firma el sistema, no la persona |
| GET `/expenses/scheduled` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ |  |
| POST `/expenses/scheduled` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| PATCH `/expenses/scheduled/:id` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expenses/scheduled/:id/pay` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expenses/scheduled/:id/cancel` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| GET `/expenses/recurring` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ |  |
| POST `/expenses/recurring` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| PATCH `/expenses/recurring/:id` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expenses/recurring/:id/pause` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expenses/recurring/:id/resume` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expenses/recurring/:id/end` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| GET `/expenses` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ |  |
| GET `/expenses/summary` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ |  |
| GET `/expenses/overview` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ |  |
| GET `/expenses/:id` | `gastos.ver` | Gastos | ✓ | ✓ | – | – | – | ✓ |  |
| POST `/expenses` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| PATCH `/expenses/:id` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |
| POST `/expenses/:id/void` | `gastos.registrar` | Gastos | ✓ | ✓ | – | – | – | – |  |

