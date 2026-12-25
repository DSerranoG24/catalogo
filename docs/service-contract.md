# Contrato de Servicio técnico (F4) — v1

Estado: **aprobado por el dueño** (2026-12-15).
Depende de `docs/inventory-v2-contract.md`, `docs/sales-contract.md`, `docs/sales-payments-cartera-contract.md`, `docs/catalog-contract.md` y `docs/s-1-diagnostico.md` (privacidad).

## 1. Propósito

Registrar cada equipo que entra al taller, desde que se recibe hasta que se entrega (o se abandona), con su diagnóstico, presupuesto, aprobación, notas, repuestos usados, costo interno y cobro. También cubre los **servicios rápidos** que hoy se registran como productos «servicio» en Inventario: pasar música, quitar un virus, quitar una cuenta FRP. El diseño debe servir a cualquier negocio de reparación, no solo al dueño.

## 2. Decisiones del dueño

| # | Decisión |
|---|---|
| D1 | Casi siempre se da precio antes de reparar. Si hace falta abrir el equipo, se cobra un **diagnóstico**. |
| D2 | El diagnóstico **se descuenta** de la reparación: si se repara, el cliente paga **el mayor** entre diagnóstico y reparación. Si no se repara, paga solo el diagnóstico. Se cobra **al final**. |
| D3 | El cliente ve **un solo precio**. Por dentro se guardan el costo de los repuestos y lo que cobra un colega, para conocer la ganancia. |
| D4 | Casi siempre repara el dueño. Las reparaciones difíciles van **donde un colega**, que le cobra; el dueño cobra al cliente con un margen. |
| D5 | **Repuestos** en una sección propia. Usan el mismo motor del inventario, nunca salen en la tienda ni en Vender y **no se venden sueltos**. Al usarlos en una orden se descuentan solos. |
| D6 | Las reparaciones **pueden quedar fiadas** (pasan a Cartera), pero la opción viene desactivada por defecto. |
| D7 | Garantía **opcional por orden**: 0, 10, 30 días u otro valor. Si el repuesto es genérico, normalmente sin garantía. |
| D8 | Comprobante al recibir y al entregar, en **PDF y texto para WhatsApp**. |
| D9 | Se anotan todos los detalles con que llega el equipo y las novedades durante la reparación. Se pueden tomar **fotos** (opcional). |
| D10 | Equipos no recogidos: se le recuerda al cliente con regularidad. A los **3 meses** el equipo queda para el local («Abandonado») y se puede **pasar al inventario o a Repuestos** con un botón (por ejemplo, para formatearlo y venderlo). |
| D11 | Contraseña o patrón del equipo: opcional, oculto y **borrado al entregar**. Abono al recibir: opcional. |
| D12 | **Se retira el tipo «Servicio» del inventario.** Los servicios se cobran según el equipo y el trabajo, no con precio fijo, así que pasan a Servicio técnico como **servicio rápido**. |

## 3. Entidades

### 3.1 Orden de servicio
- **Número** consecutivo por cuenta (p. ej. `OS-0001`) y fechas de cada estado.
- **Tipo:** `REPAIR` (reparación, con recepción y diagnóstico) o `QUICK` (servicio rápido: descripción y precio; puede o no dejar el equipo).
- **Cliente:** enlazado a `customers` y con copia de nombre y teléfono al momento de crear la orden (principio de copia).
- **Equipo:** marca y modelo (del diccionario de modelos de I-10), color, IMEI o serial opcional, accesorios recibidos (cargador, forro, SIM, memoria, otro).
- **Recepción:** falla reportada por el cliente, estado físico (lista de revisión: enciende, pantalla, táctil, cámaras, botones, carga, audio, señal, rayones o golpes, humedad) y notas.
- **Contraseña o patrón:** opcional, cifrado en reposo, visible solo al abrir la orden; se borra al entregar o al abandonar.
- **Fotos:** hasta 8 por orden, privadas (nunca públicas).
- **Bitácora:** notas con fecha, marcadas como *interna* o *para el cliente*. Las notas para el cliente salen en el comprobante de entrega.
- **Precio:** diagnóstico (opcional), precio de reparación aprobado y total calculado (ver 5).
- **Costos internos:** repuestos usados (costo al momento de usarlos) y costo del colega. La ganancia es total menos costos y no se muestra al cliente.
- **Garantía:** días (0 por defecto) y nota.
- **Colega:** nombre (texto libre hasta F2c), costo, fechas de envío y de regreso.

### 3.2 Repuesto
- Es una referencia del inventario marcada para **uso interno de repuestos**: no sale en la tienda, ni en Vender, ni en la lista principal de Inventario.
- Tiene su propia pantalla, **«Repuestos»**, con el mismo motor: variantes, stock, costo, entradas, Excel (I-11) y compatibilidades («Pantalla A36» sirve para A37).
- Al usarlo en una orden, sale con un movimiento enlazado a esa orden. Si la orden se cancela antes de entregarse, el dueño dice de cada uno si vuelve con un movimiento contrario o si quedó instalado.
- Cómo quedó hecho: [sección 19](#19-f4-3-repuestos-y-su-uso-en-las-órdenes).

## 4. Estados y transiciones

```
RECEIVED → DIAGNOSING → QUOTED → APPROVED → IN_REPAIR ⇄ AT_COLLEAGUE → READY → DELIVERED
                          └──→ REJECTED ──→ READY (devolver sin reparar)
            (cualquiera antes de READY) → NOT_REPAIRABLE → READY
READY ──(3 meses sin recoger)──→ ABANDONED
(cualquiera antes de DELIVERED) → CANCELLED (con motivo)
QUICK: RECEIVED → READY → DELIVERED (o directo a DELIVERED si se hace al momento)
```

- Pasar a `APPROVED` exige registrar cómo aprobó el cliente (en persona, WhatsApp o llamada) y la fecha.
- **Precio después de aprobado** (decisión del dueño, 16/12/2026):
  - **Bajarlo** no pide otra aprobación ni cambia el estado. Queda en el historial de la orden con el precio nuevo, quién lo hizo y cuándo (evento `PRICE_LOWERED`).
  - **Subirlo** vuelve a `QUOTED` y hay que aprobar otra vez.
- **Garantía** (decisión del dueño, 16/12/2026): se salta el presupuesto y la aprobación. Pasa de `DIAGNOSING` a `IN_REPAIR`, y su total es $0.
- Cada cambio de estado deja un evento inmutable: de, a, actor y fecha.
- `DELIVERED`, `ABANDONED` y `CANCELLED` son finales. Para corregir, se usan los mismos mecanismos compensatorios que en Ventas.

## 5. Precio y cobro

- **Total a cobrar:**
  - Reparada: `max(diagnóstico, reparación aprobada)`.
  - No reparada (rechazada o sin arreglo): el diagnóstico (0 si no hubo).
  - Servicio rápido: el precio escrito.
- **Abonos:** opcionales en cualquier momento, como anticipos. El cobro final se hace al entregar, con pagos mixtos.
- **Fiado:** solo si la cuenta lo tiene activado (por defecto no). La deuda nace al entregar y pasa a Cartera con el número de la orden.
- **Registro del cobro:** al entregar se genera el documento de cobro que usan los módulos existentes (Ventas, Cartera, Reportes). Así cuenta en la caja, en la utilidad y en Cartera sin duplicar lógica. Cómo se representa una línea de servicio sin producto lo resuelve el diagnóstico F4-0.
- El servidor calcula todos los importes: `BigInt` COP e idempotencia como en Ventas.

## 6. Garantía de la reparación

- Si la orden tiene días de garantía, al entregarla queda registrado el fin de la garantía.
- Un reclamo dentro del plazo abre una **orden nueva de tipo garantía**, enlazada a la original, sin cobro de mano de obra. Los repuestos se registran como costo.
- Un reclamo fuera de plazo pide confirmación con motivo, como en I-6.
- El reclamo de garantía de un **producto vendido** (I-6, «Enviar a servicio técnico») también abre una orden de tipo garantía.

## 7. Equipos no recogidos

- **Recordatorios por WhatsApp** (wa.me, igual que en Cartera) cuando la orden está en `READY`: cada 15 días por defecto, configurable en Mi negocio. La app los sugiere y el dueño los envía.
- **A los 90 días en `READY`**, la orden aparece como «Para abandono». El dueño confirma y pasa a `ABANDONED`.
- **«Pasar a inventario»** (opcional): crea el equipo como unidad usada (con IMEI si lo tiene) en Inventario o como repuesto «para piezas», con costo 0. Queda enlazado a la orden.
- El plazo y la condición de abandono salen impresos en el comprobante de recibido. Las condiciones son editables en Mi negocio. La app no da asesoría legal.

## 8. Comprobantes

**Desde F4-8 los dos son un solo documento, el informe de la orden ([24](#24-f4-8-un-solo-informe-por-orden-y-valor-estimado)).** Lo que sigue es la decisión original.

- **Recibido:** número, fecha, cliente, equipo, accesorios, estado físico, falla, diagnóstico estimado si lo hay, condiciones (incluido el abandono) y enlace o PDF para WhatsApp. Nunca incluye la contraseña.
- **Entrega:** trabajo realizado, notas para el cliente, total, pagos, saldo y garantía.
- Los dos se pueden reenviar. Usan los datos de Mi negocio y guardan una copia de los datos del vendedor, como las cotizaciones.

## 9. Retiro del tipo «Servicio» del inventario (D12)

- Ya no se pueden crear referencias `SERVICE`.
- Las existentes se **archivan**: no se borran y el historial de ventas queda intacto.
- En Vender, el botón de servicios se reemplaza por **«Servicio rápido»**, que crea y cobra una orden `QUICK` en el mismo flujo.
- El diagnóstico F4-0 cuenta cuántos servicios hay y si alguno tiene ventas, para planear el cambio sin romper reportes.
- **Hecho en F4-7 ([23](#23-f4-7-servicio-rápido-en-vender-y-cierre-de-f4)):** la API, el alta rápida y el Excel rechazan el tipo «Servicio» con «Los servicios se registran en Servicio técnico». No se archivó nada automáticamente: producción tenía 0 referencias de servicio (dato del dueño, 15/12/2026), y una que exista se sigue leyendo y se archiva a mano.

## 10. Integración

- **Clientes:** la misma tabla; búsqueda por nombre o teléfono; crear cliente desde la orden.
- **Inventario:** Repuestos (3.2); equipos abandonados que pasan a inventario; las unidades propias con IMEI en garantía usan el estado `IN_SERVICE` ya previsto.
- **Ventas, Cartera y Reportes:** cobro al entregar (5); utilidad del taller = total menos costos internos.
- **Campana (F7):** órdenes listas sin recoger, presupuestos sin respuesta y abandono próximo.
- **Privacidad (S-3):** la orden, su bitácora, sus fotos y sus copias del cliente entran en la limpieza del cierre de cuenta y en «Anonimizar cliente». La contraseña nunca entra en recibos ni en logs.

## 11. Privacidad y seguridad

- Todo limitado por `ownerId`, con FK compuestas.
- La contraseña va cifrada, nunca se registra en logs, recibos ni respuestas de listas, y se borra al cerrar la orden.
- Las fotos van en un bucket privado con enlaces firmados de corta duración.
- Los recibos de idempotencia guardan solo ids y cantidades (regla S-2).

## 12. Casos límite

- El cliente rechaza el presupuesto después de que se usó un repuesto: el repuesto vuelve con un movimiento contrario solo si no se instaló; si se instaló, es costo de la orden.
- El colega no puede repararlo: la orden vuelve a `IN_REPAIR` o pasa a `NOT_REPAIRABLE`, y su costo se registra igual si lo cobró.
- Hay abono y no se repara: el abono cubre el diagnóstico y el resto se devuelve o queda como saldo a favor (Cartera).
- El total sube por un hallazgo en la reparación: vuelve a `QUOTED` y se aprueba de nuevo.
- Equipo sin IMEI legible: se registra el serial o «sin IMEI» con nota.
- Orden de un cliente anonimizado: se conserva la orden, sin los datos personales.

## 13. Fases

| Fase | Contenido | Migración |
|---|---|---|
| F4-0 | Diagnóstico sin código: cómo encaja el cobro en Ventas (línea sin producto), servicios existentes y sus ventas, IMEI de equipos de clientes frente a unidades propias, numeración, cifrado de la contraseña | No |
| R4 | Maqueta de Servicio técnico (planificador) | No |
| F4-1 | Esquema: órdenes, eventos, bitácora, fotos, repuestos (marca de uso interno), costos internos, numeración | Sí |
| F4-2 | API: crear y recibir, estados, presupuesto y aprobación, bitácora, fotos | No |
| F4-2b | Corregir los datos de la recepción y borrar la contraseña sin cancelar, con su evento (antes de F4-4) | Sí |
| F4-3 | Repuestos: pantalla, uso en órdenes con movimientos | No |
| F4-4 | Interfaz R4 y comprobantes (PDF y WhatsApp) | No |
| F4-5 | Cobro al entregar, abonos, fiado opcional y Cartera; utilidad del taller; corregir la marca y el modelo del equipo, con su evento de antes y después; guardar la decisión «quedó instalado» de cada repuesto | Sí |
| F4-6 | Colega, garantía, recordatorios, abandono, «Pasar a inventario» y productos del inventario en la orden (decisión del dueño, 17/12/2026) | Sí |
| F4-7 | Retiro del tipo «Servicio» del inventario y «Servicio rápido» en Vender. **Hecha** ([23](#23-f4-7-servicio-rápido-en-vender-y-cierre-de-f4)) | No |
| ~~F4-8~~ | Privacidad: integración con el cierre de cuenta y «Anonimizar cliente» (S-3). **Absorbida:** cada fase metió sus tablas en la privacidad, como exige `Agents.md` ([diagnóstico F4-0](f4-diagnostico.md)) | — |
| F4-8 | Un solo informe en PDF por orden y valor estimado al recibir. Publicada en `main` (`8fb232c`, 24/12/2026), con su migración aplicada ([24](#24-f4-8-un-solo-informe-por-orden-y-valor-estimado)) | Sí |

## 14. Criterios de salida

- Recibir un equipo, diagnosticar, presupuestar, aprobar, reparar con repuestos, entregar y cobrar, con comprobantes en PDF y WhatsApp.
- El total respeta la regla del diagnóstico (D2).
- Los repuestos se descuentan y su costo aparece en la ganancia de la orden.
- Un servicio rápido se cobra en un paso desde Servicio técnico o desde Vender.
- Los equipos sin recoger generan recordatorios y, a los 90 días, se pueden pasar a inventario.
- No queda ningún producto de tipo servicio activo en Inventario y el historial sigue intacto.
- El cierre de cuenta y «Anonimizar cliente» limpian los datos de las órdenes.

Resultado de cada criterio al cerrar F4: [23.7](#237-criterios-de-salida-de-la-sección-14).

## 15. Fuera de este bloque

- Varios técnicos con permisos (F6, roles).
- Agenda o citas.
- Proveedores formales y compras (F2c).
- Firma digital del cliente.
- Portal para que el cliente consulte su orden (posible fase futura).

## 16. Decisiones tras F4-0 (2026-12-15)

1. **Cobro (opción a):** al entregar, la orden crea una venta entregada con una línea sin producto (reutiliza pagos mixtos, fiado, Cartera, devoluciones y utilidad). Los anticipos quedan como saldo a favor del cliente reservado para la orden y se aplican al entregar.
2. **Cliente:** el anticipo y el fiado exigen cliente. Un servicio rápido de mostrador pagado completo puede ir sin cliente.
3. **Costos de órdenes no cobradas** (p. ej. garantías) restan de la utilidad.
4. **«Anonimizar cliente»** borra IMEI y serial de los equipos que el cliente trajo a reparar; la garantía de esas reparaciones se verifica por número de orden; si tiene una garantía vigente, la app avisa antes.
5. **Equipo abandonado que el negocio vendió antes:** reingresa la unidad existente (su IMEI ya está registrado); sin IMEI entra por cantidad o como repuesto.
6. **Caja:** el cobro cuenta en ventas, utilidad y Cartera; el arqueo llega con Reportes (F5).
7. **Además (2026-12-16):** bajar el precio aprobado no pide nueva aprobación y queda en el historial; subirlo vuelve a presupuesto; en «Listo» no se puede subir; la garantía salta el presupuesto con total $0.

Datos de producción (2026-12-15): 0 referencias de tipo servicio y 0 ventas con servicios; bucket privado; 0 unidades con IMEI; 6 clientes.

## 17. API de F4-2 (sin migración)

Todas las rutas usan la cuenta de la sesión. Una orden de otra cuenta responde 404. Detalle de campos y errores: `catalog-api/openapi.json`.

### 17.1 Rutas

| Ruta | Qué hace |
|---|---|
| `GET` y `PUT /api/service-settings` | Condiciones del comprobante y días de recordatorio (15) y abandono (90) |
| `GET /api/service-orders` | Lista de 25 en 25, con `q`, `status` o `group`, `type` y `page` |
| `GET /api/service-orders/summary` | Contadores por grupo de estados |
| `POST /api/service-orders` | Recibir una reparación o anotar un servicio rápido |
| `GET /api/service-orders/:id` | Detalle con historial, bitácora y fotos |
| `POST /api/service-orders/:id/diagnose`, `quote`, `approve`, `reject`, `start`, `not-repairable`, `ready`, `cancel` | Un paso de la orden |
| `POST /api/service-orders/:id/price` | Cambiar el precio |
| `POST /api/service-orders/:id/notes` | Nota interna o para el cliente |
| `PUT /api/service-orders/:id/unlock` | Guardar o reemplazar la contraseña |
| `POST /api/service-orders/:id/unlock/view` | «Ver contraseña» |
| `POST /api/service-orders/:id/photos` y `.../photos/:photoId/delete` | Agregar y borrar una foto |
| `POST /api/service-orders/:id/deliver` | Entregar y cobrar, desde F4-5 ([21](#21-f4-5-entregar-y-cobrar)) |

### 17.2 Reglas

- **Versión.** Cada paso, cambio de precio y contraseña envía `expectedVersion`. Si la orden cambió, responde 409 con la versión actual y no hace nada. Las notas y las fotos no la piden, porque no pisan el trabajo de nadie.
- **Repeticiones.** Cada escritura lleva `operationId`. Repetirla devuelve la orden sin escribir otra vez; con otros datos, 409. El recibo guarda ids y una huella, nunca lo escrito.
- **Número.** Sale en la misma transacción que la orden. Si la orden falla, el número no se gasta.
- **Total.** Lo calcula el servidor al pasar a «Listo» y cada vez que baja el precio en «Listo»:

| Caso | Diagnóstico | Reparación | Total |
|---|---|---|---|
| Reparada | 20.000 | 100.000 | 100.000 |
| Reparada, diagnóstico mayor | 50.000 | 30.000 | 50.000 |
| Rechazada | 20.000 | 100.000 | 20.000 |
| No reparable, sin diagnóstico | — | — | 0 |
| Servicio rápido | — | 10.000 | 10.000 |

- **«Paga el cliente»** (`customerPays`, en la lista y el detalle). Lo que cobraría la orden como está ahora, con la misma regla del total. Aparece desde el presupuesto; en un servicio rápido, desde el principio. Es nulo antes del presupuesto y en una orden cancelada. Desde «Listo» es el total.
- **Precio después de aprobado.** Bajar deja el evento y no cambia el estado. Subir cualquiera de los dos importes vuelve a presupuesto. En «Listo» solo puede bajar. En una orden rechazada o no reparable solo se puede bajar el diagnóstico.
- **Bitácora.** Las notas no se editan. Una nota nueva puede anular otra, una sola vez; las dos se siguen viendo.
- **Fotos.** Siempre en el bucket privado de R2, aunque las de productos sigan en Supabase. La ruta solo lleva ids. Las URL duran 10 minutos. Al borrar una foto, la cola de limpieza retira el archivo y su miniatura.
- **Contraseña.** PIN, patrón (puntos del 1 al 9) o texto. Se guarda con AES-256-GCM, ligada a su cuenta y a su orden. Las listas y el detalle solo dicen si hay una. «Ver contraseña» deja el evento `UNLOCK_VIEWED`. Se borra al cancelar; al entregar, en F4-5.
- **Marca y modelo.** Se elige un modelo del diccionario (`modelId`) o se escriben `brandName` y `modelName`. Como en I-10b, se reutilizan si ya existen, sin distinguir mayúsculas ni espacios, y si no, se crean con su historial en la misma transacción. Si la orden falla, no queda nada creado.
- **Contadores** ([maqueta R4](diseno/servicio.png)):

| Campo | Maqueta | Estados |
|---|---|---|
| `open` | Abiertas | Todas las no terminadas: `inWorkshop` + `waitingApproval` + `ready` |
| `inWorkshop` | En taller | `toDiagnose` + `inRepair` + `atColleague` |
| `atColleague` | «2 donde un colega» | `AT_COLLEAGUE` (desde F4-6) |
| `toDiagnose` | En diagnóstico | `RECEIVED`, `DIAGNOSING` |
| `waitingApproval` | Sin respuesta, Esperando respuesta | `QUOTED` |
| `inRepair` | En reparación | `APPROVED`, `IN_REPAIR` |
| `ready` | Listos para entregar, Listas | `READY` y, por devolver, `REJECTED` y `NOT_REPAIRABLE` |
| `toAbandon` | Para abandono | Las `READY` que cumplieron los días de abandono de su orden. Siguen contando en `ready` |

  Los mismos nombres sirven de filtro en `group`, menos `atColleague`, que se filtra con `status=AT_COLLEAGUE`. La lista y el detalle dicen `toAbandon` por orden. «Ganancia del mes» necesita el cobro y los costos (F4-3 y F4-5).
- **Búsqueda.** Todas las palabras deben coincidir. El número se puede escribir `12` u `OS-0012`. El teléfono, el IMEI y el serial se buscan desde 4 dígitos.

### 17.3 Revisión contra la sección 16 (16/12/2026)

Sin diferencias. De la API de F4-2 dependen:

- **16.2:** el servicio rápido admite una orden sin cliente; la reparación lo exige.
- **16.4:** las órdenes abiertas bloquean la anonimización; después, IMEI y serial quedan vacíos y la orden se encuentra por su número.
- **16.7:** bajar, subir y «Listo» como está escrito, en la API y en la base. La garantía está en la base; su recorrido llega con F4-6.

Los puntos 1, 3, 5 y 6 son de F4-5, F4-6 y F5.

### 17.4 Límites de esta fase

- Corregir la recepción y borrar la contraseña sin cancelar van en F4-2b ([sección 18](#18-f4-2b-corregir-la-recepción-y-borrar-la-contraseña)).

## 18. F4-2b: corregir la recepción y borrar la contraseña

Migración `20261216200000_service_intake_changes` ([despliegue](despliegue-f4-2b.md)). Solo con la orden abierta, también en «Listo».

- **`POST /api/service-orders/:id/intake`** corrige `color`, `imei`, `serial`, `accessories`, `accessoriesNote`, `reportedFault`, `intakeNotes` y `checklist`.
  - Solo cambia lo que llega. `null` o un texto vacío borra el dato; la falla es obligatoria. `checklist` reemplaza la lista completa.
  - Pide `expectedVersion`. Si nada cambia, responde 409 «No hay nada que corregir».
  - Un servicio rápido solo admite color, IMEI y serial, y solo si tiene un equipo.
  - Avisa si el último dígito del IMEI no coincide, sin impedir el cambio.
- **`POST /api/service-orders/:id/unlock/delete`** borra la contraseña. Funciona también si falta la clave del servidor.
- **Historial.**
  - `INTAKE_EDITED` trae en `changes` cada campo corregido, con `from` y `to`.
  - `UNLOCK_DELETED` guarda solo quién y cuándo.
  - La base rechaza el cambio si su evento falta o no coincide con los valores reales.
- **Privacidad.** `changes` puede llevar IMEI y textos del cliente. El cierre de cuenta y «Anonimizar cliente» dejan los nombres de los campos, sin valores.
- **Fuera:** el cliente, la marca y el modelo no se pueden corregir. La marca y el modelo se corrigen desde F4-5 ([21.8](#218-pendientes-de-f4-2b-y-f4-3)).

## 19. F4-3: Repuestos y su uso en las órdenes

Sin migración: la marca `internalUse`, los costos internos y el enlace del movimiento con la orden ya venían de F4-1. La pantalla de la orden llega en F4-4; aquí está su API.

### 19.1 Qué es un repuesto y dónde no aparece

- Un repuesto es una referencia por cantidad (`QUANTITY`) con `internalUse`. Un celular con IMEI o un servicio no pueden serlo.
- **La regla vive en un solo lugar:** `catalog-api/src/services/spare-parts.ts`. La usan la tienda (elegibilidad, carrito, pedidos, banners y destacados), la búsqueda y las tarjetas de Vender, la lista y las cifras de Inventario, Inicio, Catálogo y las métricas de plataforma.
- Una venta nueva, una en curso o un pedido con un repuesto responden 409 `PART_NOT_SELLABLE`. Las ventas confirmadas antes siguen igual, con sus entregas y devoluciones.
- `GET /api/inventory/products`, `/summary` y `/search` aceptan `section`: sin ella, o con `inventory`, no hay repuestos; con `parts`, solo repuestos.
- **Inicio** no cuenta como agotados los servicios, los repuestos ni los productos archivados. Los repuestos bajos o agotados se ven en su pantalla.

### 19.2 Pantalla Repuestos

`/dashboard/inventario/repuestos`, desde «Repuestos» en Inventario. Es el mismo motor de Inventario:

- Lista con existencias, costo, mínimo y bajo o agotado; filtros, y búsqueda que encuentra por compatibilidad.
- Alta con el formulario de lista de I-9. El costo es obligatorio si hay stock inicial.
- Ficha con variantes, existencias, movimientos, ajustes, bajas y «También sirve para».
- **Entrada con costo** (`POST /api/inventory/variants/:id/part-entries`): suma existencias y deja el costo de esa compra como costo de la variante. Las órdenes conservan el que copiaron.
- **Sin precio de venta.** La tabla guarda el costo junto a un precio obligatorio, así que un repuesto creado aquí guarda precio 0 y la pantalla no lo muestra. Un producto que viene de Inventario conserva su precio, también sin mostrarlo.

### 19.3 Pasar de una sección a la otra

`POST /api/inventory/products/:id/internal-use`, desde la ficha. Se conservan existencias, costos, ventas, movimientos y compatibilidades. Al pasar a Repuestos, el producto deja de ser destacado.

- Si el producto tiene ventas, ventas en curso o pedidos pendientes, responde 409 `PRODUCT_MOVE_CONFIRM` con las cantidades. La pantalla dice qué cambia y el dueño confirma.
- Al volver a Inventario, avisa también si se usó en órdenes o si tiene variantes sin precio.

### 19.4 Uso en una orden

| Ruta | Qué hace |
|---|---|
| `GET /api/service-orders/:id/part-options` | Repuestos para elegir. Sin `q`, los que sirven para el equipo, por nombre o por compatibilidad |
| `POST /api/service-orders/:id/parts` | Usa un repuesto |
| `POST /api/service-orders/:id/parts/:costId/return` | Lo devuelve a las existencias, con motivo |
| `POST /api/service-orders/:id/reject` y `/cancel` | Con repuestos usados, piden `parts` |

- **Usar.** En una sola transacción descuenta las existencias con un movimiento enlazado a la orden y copia el costo de ese día. Sin existencias suficientes responde 409 y dice cuántas hay. Se puede con la orden abierta, menos en «Listo».
- **Devolver.** Un movimiento contrario, una sola vez y por la cantidad completa. El uso queda en el historial como devuelto y su costo deja de sumar. Se puede en cualquier orden abierta.
- **Cancelar o rechazar.** Cada repuesto usado necesita una respuesta: `RETURN` (vuelve) o `INSTALLED` (queda como costo). Si falta alguna, 409 `SERVICE_PARTS_PENDING` con la lista y no cambia nada.
  - «Instalado» no se guarda aparte: si una orden rechazada se cancela después, se vuelve a preguntar. Desde F4-5 la decisión de cada repuesto queda guardada ([21.8](#218-pendientes-de-f4-2b-y-f4-3)).
  - «No reparable» no pregunta: lo que sobre se devuelve a mano.
- **Detalle.** `parts` trae cada uso; `costs`, los totales; `provisionalProfit`, lo que paga el cliente menos los costos. `costs.withoutCost` cuenta los usos sin costo conocido, que la ganancia no descuenta. La ganancia definitiva llega con el cobro (F4-5).
- Todas son idempotentes y siguen el orden de bloqueo: cuenta → recibo → orden → artículos. El recibo guarda ids y cantidades.

### 19.5 Excel

Una columna **«Sección»** («Inventario» o «Repuestos») en la misma hoja. Detalle: [contrato de Inventario, 9.20](inventory-v2-contract.md#920-f4-3-sección-inventario-o-repuestos).

### 19.6 Límites

- «Compatibilidades por modelo» (I-10c) y el contador de productos por categoría incluyen los repuestos (decisión del dueño, 16/12/2026).
- **Volver a la versión anterior.** La API anterior a F4-3 (`063ba0c`) no conoce la regla: con repuestos ya creados, los mostraría en Inventario y en Vender con precio 0. En la tienda no saldrían los creados aquí, porque no tienen precio; uno pasado desde Inventario sí volvería a salir.
- **Durante el despliegue.** El panel nuevo con la API anterior dice «Repuestos estará disponible en unos minutos». El panel anterior con la API nueva sigue igual, sin repuestos a la vista.
- Compras y proveedores van en F2c; el costo del colega, en F4-6.

## 20. F4-4: pantallas y comprobante de recibido

Sin migración. El menú tiene un grupo **Taller** con **Servicio técnico** y **Repuestos** (en el celular, dentro de «Más», con los mismos grupos). Inventario conserva un enlace discreto, «Ver repuestos» (decisión del dueño, 16/12/2026). Servicio técnico está en `/dashboard/servicio`, según la maqueta R4. No entrega ni cobra: eso llega en F4-5.

### 20.1 Pantallas

- **Lista.** Filtros con sus contadores, búsqueda por número, cliente o IMEI y la orden abierta al lado en computador. En el celular, la orden se abre encima.
- **Recibir equipo.** Cliente, equipo y revisión en tarjetas. La contraseña es PIN, clave o patrón; sin `SERVICE_SECRET_KEYS` ese campo queda desactivado con su explicación. Al guardar se ofrecen las fotos, el PDF y el mensaje.
- **Servicio rápido.** Trabajo y precio; el cliente y el equipo son opcionales.
- **Detalle.** Todas las acciones de las secciones 17, 18 y 19: estados, presupuesto, aprobación, repuestos, notas, fotos, contraseña, corrección y cancelación. «Entregar» aparece desactivado con «Llega pronto».
- **Costos y ganancia** van en una tarjeta aparte, «Solo lo ves tú». Todos los importes vienen de la API.
- **Ajustes → Servicio técnico.** Condiciones del comprobante, y días del recordatorio y del abandono. El recordatorio se guarda, pero no actúa hasta F4-6.

### 20.2 Comprobante de recibido

**Reemplazado en F4-8 por el informe ([24.3](#243-qué-reemplaza)).**

`GET /api/service-orders/:id/receipt` devuelve un PDF A4 de una página, privado y sin guardarse en el servidor (`private, no-store`).

- Trae los datos de la tienda, el cliente, el equipo con su IMEI, la revisión, los accesorios, la falla, el diagnóstico estimado, las condiciones copiadas al recibir y dos firmas.
- **Nunca** trae la contraseña, las notas internas, los repuestos ni los costos.
- Un servicio rápido responde 409 `SERVICE_RECEIPT_UNAVAILABLE`. Con dos PDF a la vez, el tercero responde 503 `SERVICE_RECEIPT_BUSY`.
- Si se corrigió la recepción, el PDF sale con los datos actuales y dice **«Datos corregidos el dd/mm»**, con el día de la última corrección. Una corrección que solo toca las notas internas no lo muestra, porque no se imprimen.
- El plazo para recoger es de **90 días** si el dueño no lo cambia en Ajustes. Cada orden conserva el del día en que se recibió.
- No hay enlace público: el PDF se descarga y el dueño lo adjunta si quiere enviarlo.

### 20.3 Mensajes de WhatsApp

Textos para `wa.me`: recibido, presupuesto y listo para recoger. Se pueden revisar antes de abrir WhatsApp. No llevan la contraseña, el IMEI completo ni costos internos. Un teléfono al que no se le puede armar el enlace ofrece «Copiar».

### 20.4 Otros cambios

- **Inicio:** «Stock bajo» ya no cuenta los productos archivados.
- **Historial tolerante:** el panel lee una venta con una línea sin producto, que creará F4-5. Esa línea no ofrece reclamo de garantía. Esta versión debe estar publicada **antes** que F4-5 ([diagnóstico, riesgo 6](f4-diagnostico.md)).
- «Anonimizar cliente» y el cierre de cuenta explican qué se borra de las órdenes de servicio.

### 20.5 Diferencias con la maqueta

| Maqueta | Pantalla | Motivo |
|---|---|---|
| «Presupuesto enviado» y «Reenviar» | «Esperando respuesta» y «Enviar» | La API no sabe si el mensaje se envió |
| «Ganancia del mes» | No está | Depende del cobro (F4-5) |
| «Patrón guardado» | «Contraseña guardada» | La API no dice el tipo sin mostrarla |
| — | Filtro «Canceladas», fotos e historial | Hacían falta para consultar todo |

### 20.6 Límites

- **Durante el despliegue.** Con la API anterior, el panel nuevo avisa que el PDF aún no está disponible. El panel anterior con la API nueva sigue igual.
- Entregar y cobrar llega con F4-5 ([21](#21-f4-5-entregar-y-cobrar)).

## 21. F4-5: entregar y cobrar

Publicada en `main` (`6025249`, 17/12/2026), con la migración aditiva `20261217100000_service_charges` aplicada en producción ([runbook](despliegue-f4-5.md)). El dueño aprobó ese día los puntos 21.3 (fiado apagado por defecto) y 21.4 (sin venta de $ 0). Aplica la sección 16, puntos 1, 2, 3 y 6.

### 21.1 Cómo se mueve el dinero

No hay una segunda contabilidad: todo usa los libros de Ventas y Cartera.

- **Entregar** crea una **venta entregada** con una sola línea, sin artículo, enlazada a la orden. Su precio es el total de la orden y su costo, los costos internos no devueltos. La calcula el servidor; el panel solo dice cómo se paga.
- **Orden de aplicación:** primero los anticipos de la orden, después los pagos y el saldo a favor libre que el dueño elija, y al final el fiado.
- **Total 0** (garantía, o rechazada sin diagnóstico): se entrega sin venta y sin pagos.
- **Servicio rápido:** se puede entregar desde «Recibido». La pantalla guarda y cobra con un solo botón; si solo falla el cobro, la orden queda guardada y se cobra después.
- Una orden tiene como máximo una venta. La base lo impide con un índice único.
- La venta cuenta en Ventas, utilidad y Cartera el día de la entrega.

| Ejemplo | Anticipo | Al entregar | Resultado |
|---|---|---|---|
| Reparación de $ 100.000 con un flex de $ 25.000 | $ 40.000 por Nequi | $ 30.000 en efectivo y $ 30.000 con tarjeta | Venta de $ 100.000 pagada; ganancia $ 75.000 |
| Reparación de $ 95.000 con fiado activado | — | $ 50.000 en efectivo y $ 45.000 fiados | Venta de $ 95.000; Cartera sube $ 45.000 |
| No se repara y no había diagnóstico | $ 20.000 | Nada que cobrar | Sin venta; los $ 20.000 quedan como saldo a favor libre |

### 21.2 Anticipos

- Se reciben en la recepción o en el detalle, con un medio de pago, y exigen cliente.
- Son saldo a favor **reservado** para la orden. Mientras está abierta no se pueden usar en otra venta, cruzar con una deuda ni devolver: lo impiden la API y la base.
- Al entregar se aplican solos. Lo que sobra, o todo si la orden se cancela, queda como saldo a favor libre del cliente.
- Un anticipo mal escrito se anula con motivo, con un movimiento contrario y mientras la orden esté abierta.
- Un anticipo no es una venta: no cuenta en Ventas ni en la utilidad hasta la entrega.

### 21.3 Fiado

Desactivado por defecto. Se activa en **Ajustes → Servicio técnico → «Permitir fiado en reparaciones»**. Usa el plazo, el cupo y la confirmación de Ventas. Exige cliente.

### 21.4 Órdenes sin cobro con repuestos usados

Los costos de una orden cancelada, o entregada por $ 0, **restan de la utilidad el día en que terminó**, en Inicio y en «Ganancia del mes». No se crea una venta de $ 0:

- Inflaría el número de ventas y bajaría el promedio por venta.
- Ocuparía el Historial con ventas que no lo son.
- Una venta de $ 0 no pasa las reglas de importes actuales.
- Tampoco se registra un gasto: el repuesto ya se contó al comprarlo y aparecería en Gastos sin haber pagado nada.

Un repuesto devuelto al stock no resta.

### 21.5 Devoluciones

Se hacen desde el Historial, con la venta completa. El dinero sigue las reglas de Ventas: queda como saldo a favor o se devuelve. Los repuestos no vuelven al stock y su costo se queda. La orden no se abre otra vez: guarda el evento `SALE_RETURNED`.

### 21.6 Garantía y comprobante de entrega

**El comprobante de entrega se reemplazó en F4-8 por el informe ([24.3](#243-qué-reemplaza)).** La garantía sigue igual.

- Los días de garantía y lo que cubre se escriben al entregar, solo si se reparó. La fecha de fin la calcula el servidor. Los reclamos llegan en F4-6.
- `GET /api/service-orders/:id/delivery-receipt` devuelve un PDF con el trabajo, las notas para el cliente, el total, los pagos, el saldo y la garantía. **Nunca** trae la contraseña, los costos, los repuestos ni las notas internas. No tiene enlace público.
- Mensajes de WhatsApp nuevos: comprobante del anticipo y «Gracias por recoger…», con la garantía si la hay.

### 21.7 «Ganancia del mes»

En Servicio técnico: lo cobrado desde el día 1 (hora de Bogotá), menos lo devuelto y los costos internos, incluidos los de órdenes sin cobro. «Faltan costos» avisa que hay repuestos sin costo conocido, así que la ganancia real es menor. Desde R2b se calcula con la misma función de utilidad de Inicio (`catalog-api/src/services/profit.ts`); es la utilidad bruta del taller, sin los gastos del negocio.

### 21.8 Pendientes de F4-2b y F4-3

- **Marca y modelo** se corrigen mientras la orden esté abierta. El evento `DEVICE_CORRECTED` guarda el valor de antes y el de después, y el PDF de recibido dice «Datos corregidos el dd/mm».
- **«Quedó instalado»** se guarda en cada repuesto, con su evento. No se vuelve a preguntar.

### 21.9 Rutas

| Ruta | Qué hace |
|---|---|
| `POST /api/service-orders/:id/deliver` | Entrega y cobra; responde `{order, saleId}` |
| `POST /api/service-orders/:id/advances` | Recibe un anticipo. `POST /api/service-orders` también acepta `advance` |
| `POST /api/service-orders/:id/advances/:entryId/void` | Anula un anticipo |
| `POST /api/service-orders/:id/device` | Corrige la marca y el modelo |
| `GET /api/service-orders/:id/delivery-receipt` | Comprobante de entrega en PDF |

`GET /api/service-orders/summary` añade `monthProfit`, `service-settings` añade `allowCredit`, y la cuenta del cliente en Cartera añade `creditReserved` y `serviceCode`. `creditBalance` es ahora solo lo libre. Los recibos de idempotencia guardan identificadores y estados, sin datos personales.

### 21.10 Límites

- Una orden entregada no se abre otra vez. Un cobro equivocado se corrige en la venta (anular y reemplazar el pago, o devolver).
- Si el dueño registra en **Gastos** la compra de un repuesto y ese repuesto tiene costo en Inventario, la utilidad lo descuenta dos veces. Ya pasa con cualquier producto.
- El cliente de una orden no se puede cambiar.
- Colega, reclamos de garantía, recordatorios y abandono: F4-6 ([22](#22-f4-6-productos-en-la-orden-colega-garantías-recordatorios-y-abandono)). «Servicio rápido» en Vender: F4-7. Arqueo: F5.

## 22. F4-6: productos en la orden, colega, garantías, recordatorios y abandono

Publicada en `main` (`d3f733c`, 17/12/2026), con la migración aditiva `20261218100000_service_products_colleague` aplicada en producción por el dueño ([runbook](despliegue-f4-6.md)). Aplica D4, D10, los puntos 4, 5 y 7 de la sección 16 y la decisión del dueño del 17/12/2026 sobre productos del inventario.

### 22.1 Productos del inventario en una orden

«Agregar producto» busca en el inventario vendible. Los repuestos tienen su propio botón. El producto **sale del stock en ese momento**, con un movimiento enlazado a la orden.

| | «Incluido» | «Cobrar» |
|---|---|---|
| Quién lo paga | Es un regalo del negocio | El cliente, al entregar |
| Precio | Ninguno | El vigente, o uno menor con motivo (reglas V-1) |
| Costo | Se suma a los costos de la orden | Igual |
| Venta al entregar | No aparece | Una línea más, con su producto, su precio y su garantía |
| Comprobante y WhatsApp | «Incluye vidrio templado», sin precio | «2 × Forro A54, $ 60.000» |

- **«Paga el cliente»** = reparación según D2 + productos cobrados. Lo calcula el servidor (`charges`) y la pantalla lo muestra desglosado.
- El precio, la oferta, la rebaja y el costo **quedan fijos al agregarlo**. Para cambiarlos se quita y se agrega otra vez.
- Se puede agregar mientras la orden esté abierta, también en «Listo», pero no donde un colega. El mismo producto solo se cobra una vez por orden: para llevar más, se quita y se agrega con la cantidad total.
- **No se pueden agregar** equipos con IMEI (se venden en Vender), repuestos ni servicios.
- **Cancelar, rechazar o dejar sin arreglo:** se decide producto por producto si vuelve al stock o se queda con el equipo. Si se rechaza y un producto por cobrar se queda, se cobra al entregar junto con el diagnóstico. Si se cancela, no se cobra nada y queda como costo.

**Ejemplo.** Reparación de $ 120.000 con un flex de $ 25.000, dos forros de $ 35.000 rebajados a $ 30.000 por «Cliente frecuente» (costo $ 12.000 cada uno) y un vidrio incluido (costo $ 6.000):

| Línea de la venta | Valor | Costo |
|---|---|---|
| Servicio técnico OS-0001 | $ 120.000 | $ 31.000 (flex y vidrio) |
| 2 × Forro A54 (de $ 35.000 a $ 30.000) | $ 60.000 | $ 24.000 |
| **Total** | **$ 180.000** | **$ 55.000** → ganancia $ 125.000 |

Si la orden solo cobra productos, la venta solo tiene esas líneas. **Devolución:** el dueño marca aparte el cobro de la reparación, que se devuelve completo, y las unidades de cada producto, que vuelven al stock como revendibles o dañadas.

### 22.2 Donde un colega

- Desde «En reparación»: «Enviar a un colega» pide nombre (texto libre), fecha y una nota opcional. La orden queda `AT_COLLEAGUE` y no avanza hasta registrar el regreso. El cliente no ve nada de esto.
- **Al volver:** «Volvió reparado» (pasa a «Listo»), «Sigo yo con la reparación» o «No tiene arreglo». Lo que cobró es un costo interno. Si todavía no se sabe, se deja vacío: la ganancia avisa que falta y se anota después. Corregirlo exige motivo.
- La tarjeta «En taller» dice «1 donde un colega» y hay un filtro.

### 22.3 Garantía de una reparación

Desde una orden entregada, «Recibir por garantía» abre otra orden, de tipo garantía, enlazada y con total $ 0. No lleva presupuesto: Recibido → Diagnóstico → Reparación → Listo → Entregado.

- **Dentro del plazo**, sin más preguntas. **Fuera de plazo**, o si se entregó sin garantía, pide confirmación y motivo.
- Los repuestos, los productos (solo «Incluido») y lo que cobre un colega son costo de la orden y restan de la utilidad el día en que termina ([21.4](#214-órdenes-sin-cobro-con-repuestos-usados)).
- Solo puede haber una garantía abierta por reparación. La base lo impide.

### 22.4 Garantía de un producto vendido

En el Historial, un reclamo abierto ofrece «Enviar a servicio técnico». Abre una orden de garantía enlazada al reclamo. Si la venta no tenía cliente, lo pide. El celular pasa a `IN_SERVICE`: sigue siendo del cliente y no cuenta en ninguna existencia.

| Cómo termina la orden | El reclamo queda | El celular queda |
|---|---|---|
| Entregada y reparada | Cerrado: «Reparado y devuelto (OS-0008)» | Vendido |
| Entregada sin arreglo, con **cambio** | Cambiado por otro igual, sin cobrar | Averiado; el nuevo queda vendido y hereda la garantía |
| Entregada sin arreglo, con **rechazo** y motivo | Rechazado | Vendido |
| Entregada sin arreglo, «Decidir después» | Abierto | Vendido |
| Cancelada | Abierto | Vendido |
| Abandonada | Cerrado | Vendido, o disponible si pasa a inventario |

Así, un reclamo en servicio técnico ya no se queda sin salida.

### 22.5 Recordatorios

- Una orden en «Listo» aparece en «Listos sin recoger» a los días del ajuste (15 por defecto) desde que quedó lista o desde el último recordatorio. Sale en Servicio técnico y en «Requiere tu atención» de Inicio. Una orden sin teléfono no se recuerda.
- «Recordar» muestra el mensaje «Tu equipo te espera…», con los días que quedan antes del abandono. Al abrir WhatsApp se anota `REMINDER_SENT` y se vuelve a contar. **La app sugiere; el dueño envía.**
- La app no sabe si el mensaje se envió de verdad: cuenta haber abierto WhatsApp. Si el teléfono no sirve para WhatsApp, se copia el texto y «Ya le avisé» lo anota.

### 22.6 Abandono y «Pasar a inventario»

- A los días del ajuste (90 por defecto) desde que quedó «Listo», la orden sale en «Para abandono», con un último recordatorio disponible. **Nada se abandona solo:** el dueño confirma. `ABANDONED` es final, borra la contraseña y conserva la orden en el historial.
- No se cobra nada. Los costos restan de la utilidad ese día. Los anticipos quedan como saldo a favor libre del cliente. **Decisión del dueño (17/12/2026, opción a):** así se queda; si el cliente lo pide, se le devuelve con «Devolver saldo a favor» de Cartera (`POST /customers/:id/credit/refunds`), igual que cualquier otro saldo. Lo comprueba `test:service-extras-postgres` («Decision 2»): el anticipo queda reservado mientras la orden está abierta, se libera al abandonarla, no se devuelve más de lo que hay, la devolución es idempotente y el saldo queda en 0.
- **«Pasar a inventario»** es opcional y se hace una sola vez, enlazado a la orden:

| Caso | Qué entra |
|---|---|
| El negocio ya vendió ese IMEI | El mismo equipo, con su historial, usado y disponible ([16.5](#16-decisiones-del-dueño)). La venta de antes no cambia |
| IMEI nuevo | Un equipo usado con costo $ 0, en un producto nuevo o en uno que ya existe |
| Sin IMEI | Una unidad por cantidad, o «para piezas» en Repuestos |

- La utilidad de una variante con costo de referencia usa ese costo, no el $ 0 del equipo que entró. La pantalla lo avisa.

### 22.7 Privacidad

- **Abandonado:** al abandonarlo, el equipo pasa a ser del negocio. Por eso «Anonimizar cliente» **conserva su IMEI y su serial**, y borra nombre, teléfono, falla, notas, fotos y contraseña. El cierre de cuenta los borra todos.
- **Colega:** su nombre se borra al cerrar la cuenta. La nota del envío y el motivo de una rebaja se borran también con «Anonimizar cliente».
- Una orden abierta, también donde un colega, sigue bloqueando «Anonimizar cliente». Los recibos guardan identificadores y cantidades. Detalle: [diagnóstico S-1, 11.7](s-1-diagnostico.md#117-servicio-técnico-f4-6).

### 22.8 Rutas

| Ruta (`/api/service-orders`) | Qué hace |
|---|---|
| `GET /:id/product-options?q=` · `POST /:id/products` · `POST /:id/products/:costId/return` | Buscar, agregar y quitar productos |
| `POST /:id/colleague` · `/:id/colleague/return` · `/:id/colleague/:costId/cost` | Enviar, registrar el regreso y anotar o corregir lo que cobró |
| `POST /` con `type: "WARRANTY"` | Con `originOrderId` (reparación) o `claimId` (producto vendido) |
| `POST /:id/reminders` | Anotar el recordatorio |
| `POST /:id/abandon` · `GET /:id/stock-options` · `POST /:id/stock` | Abandonar y pasar a inventario |
| `POST /:id/deliver` | Cobra también los productos y acepta `claim` con la decisión del reclamo |

Todas llevan `operationId` y versión, y siguen el orden de bloqueo de `Agents.md`.

### 22.9 Límites

- El colega es un texto, no un proveedor: lo que se le debe no entra en ninguna cuenta (F2c).
- Los recordatorios no se envían solos (F3).
- Un producto agregado sale del stock aunque la orden tarde semanas en entregarse: es la decisión del dueño, no una reserva.
- «Servicio rápido» en Vender y bloquear el tipo Servicio: F4-7. Arqueo: F5.

## 23. F4-7: «Servicio rápido» en Vender y cierre de F4

Publicada en `main` (`9b2b064`, 17/12/2026), **sin migración**. Aplica D12 (sección 9) y cierra F4: **F4 cerrado**.

### 23.1 Cómo se cobra un servicio rápido junto a productos

- En Vender, el botón **«Servicio rápido»** abre una ventana corta: qué se hace, precio, cliente y equipo (marca y modelo, opcional). El cliente es el mismo del ticket: es opcional, pero el fiado lo exige.
- El servicio no es una línea del borrador. Queda en el ticket como «Servicio rápido» y su precio se suma al total que se ve; el servidor vuelve a calcular todo al cobrar.
- **Una sola llamada idempotente:** `POST /api/service-orders/quick-sale`. Dentro de una transacción, con el orden de bloqueo de `Agents.md`:
  1. Crea la orden `QUICK`.
  2. Si el ticket tiene productos, llega `draft` con `{saleId, expectedVersion}`. Bloquea ese borrador después del cliente y comprueba tres cosas: que siga en `DRAFT`, que tenga esa versión y que no tenga otro cliente.
  3. Cada línea del borrador pasa a la orden como producto «Cobrar» de F4-6, con el precio que tenía y su rebaja con motivo.
  4. Entrega la orden y la cobra con el cobro de F4-5. Ese cobro **convierte el borrador** (`DRAFT → DELIVERED`, transición que la base ya permite) en la venta de la orden, en lugar de crear otra.
- **Resultado:** una sola venta con la línea del servicio (`serviceOrderId`) y las de los productos (`serviceCostId`). Se cobra todo junto con los pagos mixtos, el saldo a favor y el fiado de Ventas. No queda ningún borrador suelto.
- **No hizo falta cambiar el modelo de la venta.** Crear otra venta habría dejado el borrador sin poder cancelarse: la base no permite `DRAFT → CANCELLED`. Mezclar el servicio con líneas que no son de la orden lo impide el disparador `sale_line_service_order`.

### 23.2 Reglas y rechazos

| Caso | Respuesta |
|---|---|
| El ticket cambió, ya se cobró o tiene otro cliente | 409 `SERVICE_QUICK_DRAFT_CHANGED`: el panel guarda el ticket otra vez y pide revisar el total |
| El borrador viene de un pedido del catálogo | 409 `SERVICE_QUICK_DRAFT_ORDER`: se cobra en Vender y el servicio aparte |
| Una línea es un servicio de Inventario (I-7) | 409 `SERVICE_QUICK_DRAFT_SERVICE` |
| Un celular con IMEI en el ticket | El panel no deja cobrar («Un celular con IMEI no se cobra junto a un servicio rápido…»), también en un borrador restaurado. La API responde 409 `SERVICE_PRODUCT_UNIT` |
| Borrador de otra cuenta o inexistente | 404 `SALE_NOT_FOUND` |
| Fiado | Sigue el ajuste `allowCredit` de Servicio técnico (`SERVICE_CREDIT_DISABLED`) y exige cliente (`CUSTOMER_REQUIRED_FOR_CREDIT`); el plazo y el cupo son los de Ventas |
| Pagos incompletos | 409 `SALE_BALANCE_DUE`; nada queda escrito |
| Misma operación repetida | La misma respuesta con `idempotent: true`; con otro cuerpo, `IDEMPOTENCY_CONFLICT` |

- Con un servicio en el ticket no hay «Guardar borrador» ni «Confirmar, entregar después»: se cobra y se entrega ahora. Los avisos de pago ya no sugieren «entregar después».
- El recibo `SERVICE_QUICK_SALE` guarda ids, estado y versión, sin datos personales. No hay tablas ni columnas nuevas, así que la privacidad no cambia.
- La venta queda en Cartera e Historial con el número OS-. Cartera reconoce la venta de una orden por su línea de servicio, no por la primera línea: las líneas no tienen orden y ahora la venta puede llevar productos.

### 23.3 Inventario

- `POST /inventory/products`, `POST /inventory/products/quick` y el Excel rechazan `SERVICE` con 409 `SERVICE_KIND_RETIRED`: «Los servicios se registran en Servicio técnico.»
- El alta rápida ya no ofrece «Servicio» y muestra ese mismo texto.
- Las referencias de servicio que ya existan se siguen leyendo (chip «Servicios», ficha) y se archivan como cualquier otra.

### 23.4 Qué se retiró de Vender

- Las tarjetas de servicios de Inventario y el precio editable de I-7: «Precio cobrado (c/u)», `chargedPrice` y el `unitPrice` del borrador.
- Escanear el código de un servicio ya no lo agrega: avisa que se use «Servicio rápido».
- Un borrador guardado con una línea de servicio de I-7 ya no se abre en Vender; sigue en Historial.
- **Lo que se mantiene:**
  - La API sigue aceptando líneas de servicio de I-7, para que un panel anterior funcione mientras se publica.
  - Las ventas antiguas con servicios se siguen leyendo, en el detalle y en la lista.
  - `servicePrice` sigue en uso: valida el precio del servicio rápido.

### 23.5 Versiones mezcladas durante el despliegue

- **API nueva con panel anterior:**
  - Vender sigue igual.
  - Crear un servicio en Inventario devuelve el mensaje en español.
  - En producción no hay servicios, así que no hay tarjetas que vender.
- **Panel nuevo con API anterior:**
  - «Servicio rápido» recibe 404 y el ticket dice «Esto se está publicando. Inténtalo de nuevo en unos minutos.»
  - No se cobra ni se crea nada.
  - El resto de Vender funciona.

### 23.6 Pruebas

- `test:quick-service-postgres` (9 comprobaciones por HTTP):
  - Servicio solo sin cliente.
  - Equipo por nombre.
  - Servicio junto a productos con rebaja.
  - Tickets rechazados (cambiado, de otra cuenta, de un pedido, con celular o con servicio antiguo).
  - Fiado.
  - Idempotencia.
  - Rechazo en Inventario y Excel.
  - Venta antigua legible.
  - Recibos sin datos personales y stock cuadrado.
- `test:service-extras-postgres` añade «Decision 2»: el anticipo de una orden abandonada se devuelve con «Devolver saldo a favor» de Cartera.
- En el panel, `test:quick-sell-browser` (6 recorridos con panel, API y PostgreSQL reales, a 1440 y 375 px; `SERVICE_SHOTS=<carpeta>` guarda las capturas):
  - Solo, con doble clic.
  - Con productos.
  - Con celular.
  - Fiado con el cliente del ticket.
  - Móvil.
  - Venta antigua en Historial.
- `test:sell-v2-browser` y `test:inventory-browser` se ajustaron a lo retirado.

### 23.7 Criterios de salida de la sección 14

| Criterio | Resultado | Dónde se comprueba |
|---|---|---|
| Recibir, diagnosticar, presupuestar, aprobar, reparar con repuestos, entregar y cobrar, con PDF y WhatsApp | Cumple (F4-2 a F4-6) | `test:service-orders-postgres`, `test:spare-parts-postgres`, `test:service-charges-postgres`, `test:service-browser`, `test:service-extras-browser` |
| El total respeta la regla del diagnóstico (D2) | Cumple | `test:service-orders-postgres` |
| Los repuestos se descuentan y su costo aparece en la ganancia | Cumple | `test:spare-parts-postgres`, `test:service-charges-postgres` («Ganancia del mes») |
| Un servicio rápido se cobra en un paso desde Servicio técnico o desde Vender | Cumple. En Servicio técnico es un paso para el dueño (F4-5: guardar y cobrar en la misma ventana, dos llamadas). En Vender es una sola operación idempotente | `test:service-browser`, `test:quick-service-postgres`, `test:quick-sell-browser` |
| Recordatorios y, a los 90 días, pasar a inventario | Cumple (F4-6) | `test:service-extras-postgres`, `test:service-extras-browser` |
| Ningún producto de tipo servicio activo en Inventario y el historial intacto | Cumple en producción (0 servicios, dato del dueño del 15/12/2026) y ya no se pueden crear. Una cuenta que tuviera alguno lo conserva legible hasta archivarlo a mano | `test:quick-service-postgres`, `test:quick-sell-browser` |
| El cierre de cuenta y «Anonimizar cliente» limpian las órdenes | Cumple: cada fase metió sus tablas en la privacidad (F4-8 absorbida) | `test:s-3-migration-postgres`, `test:f4-6-migration-postgres`, `test:service-extras-postgres` |

### 23.8 Límites

- Un ticket lleva un servicio rápido. Si se recarga la página antes de cobrar, el servicio se pierde (los productos siguen en el borrador). Se vuelve a agregar.
- Con un celular con IMEI, el servicio se cobra aparte.
- El servicio rápido de Vender no pide días de garantía. Si hacen falta, se usa el servicio rápido de Servicio técnico.
- Un servicio de precio $ 0 no se cobra desde Vender.

## 24. F4-8: un solo informe por orden y valor estimado

Publicada en `main` (`8fb232c`, 24/12/2026), con la migración aditiva `20261228100000_service_estimates` **aplicada en producción** por el dueño ([runbook](despliegue-f4-8.md)). No es la «F4-8» tachada de la [sección 13](#13-fases) (privacidad): aquella se absorbió y el número quedó libre.

### 24.1 El informe

`GET /api/service-orders/:id/report` devuelve **«Orden de servicio OS-000N»**, un PDF A4 de una o dos páginas. Se genera cada vez que se pide, en cualquier estado, con lo que hay en ese momento.

| Sección | Qué trae |
|---|---|
| 1. Recepción | Fecha y hora; cliente y teléfono; equipo, color, IMEI y serial; falla; estado físico y accesorios; valor estimado con «Valor estimado: puede cambiar tras la revisión»; anticipos; condiciones del negocio y el plazo de abandono |
| 2. Trabajo realizado | Diagnóstico y trabajo; notas para el cliente; productos cobrados aparte, con su precio; repuestos y productos incluidos en el valor; valor final; garantía |
| 3. Entrega | Fecha y hora, quién recoge, pagos y saldo |
| Firmas | Del cliente y del negocio, al dejar y al recoger |

- **Lo que aún no pasó** sale con su título y «Pendiente».
- **Nunca trae** la contraseña o el patrón, las notas internas, los costos, la ganancia, el colega ni el motivo de un cambio del estimado. La consulta del informe ni siquiera los lee.
- **Los repuestos no tienen precio propio.** Por la D3 el cliente ve un solo precio: salen por su nombre como «incluidos en el valor». Con precio propio salen los productos marcados «Cobrar».
- **Valor final** es lo que paga el cliente: el servicio más los productos cobrados. Desde que el equipo está listo hasta que se entrega es el valor por cobrar.
- Si se corrigió la recepción, dice «Datos corregidos el dd/mm», como antes. El estado físico nombra lo que no se probó («Sin probar: táctil, cámaras»).
- **Servicio rápido:** también tiene informe, sin las partes de la recepción que no existen.

### 24.2 Quién puede verlo

El informe lleva el nombre y el teléfono del cliente y el IMEI. Por eso **solo se genera desde el panel, con la sesión del negocio**: no se guarda en el servidor (`private, no-store`) y **no tiene enlace público**. La regla de que un recibo público no lleva datos personales sigue igual, porque este no es público. Si algún día se comparte por enlace, tendrá que ser otra versión, sin esos datos.

**Enviar por WhatsApp.** Un enlace `wa.me` lleva texto, no archivos. Hay dos caminos:

- **«Compartir»** entrega el PDF al menú del teléfono y ahí se elige WhatsApp. Sale en los navegadores que saben compartir archivos.
- **«Enviar por WhatsApp»** abre el chat del cliente con el mensaje escrito. El PDF se descarga y se adjunta en el chat; la pantalla lo explica.

### 24.3 Qué reemplaza

| Antes | Ahora |
|---|---|
| Comprobante de recibido (F4-4, [20.2](#202-comprobante-de-recibido)) | El informe. `GET …/receipt` se conserva y devuelve el mismo documento, para un panel abierto desde antes |
| Comprobante de entrega (F4-5, [21.6](#216-garantía-y-comprobante-de-entrega)) | El informe. Igual con `GET …/delivery-receipt` |
| Comprobante del anticipo | **Sigue, como mensaje de WhatsApp:** nunca fue un PDF. Confirma un pago en el momento. El anticipo también sale en el informe |

Dejan de existir `SERVICE_RECEIPT_UNAVAILABLE` y `SERVICE_DELIVERY_RECEIPT_UNAVAILABLE`: el informe existe siempre.

### 24.4 Valor estimado

- **Dónde:** opcional al recibir una reparación, y después con «Agregar valor estimado» o «Cambiar estimado» hasta antes de entregar. Es un monto con una nota opcional que el cliente lee. Un servicio rápido no lo lleva.
- **Cambiarlo exige un motivo** de al menos 3 letras. El motivo queda en el historial con quién y cuándo; el cliente no lo ve. El primer valor no lo pide.
- **No es el diagnóstico ni el presupuesto, y no cobra nada:** no crea deuda ni venta y no cambia lo que paga el cliente.
- Se ve en la lista, en el detalle, en el informe y en los mensajes de recibido y de avance.
- **Al entregar,** si el valor final es **mayor** que el último estimado, el panel pide marcar «El cliente aprobó el nuevo valor» y ofrece un mensaje ya escrito para preguntárselo. Sin esa marca la API responde 409 `SERVICE_ESTIMATE_APPROVAL` y no cobra nada. La aprobación queda en el historial. Si es igual o menor, o no hay estimado, no pide nada.
- Esto vale **aunque el cliente ya haya aprobado un presupuesto formal** por ese valor: el encargo compara el valor final con el último estimado. Actualizar el estimado antes evita la pregunta.
- **Quién recoge** se escribe al entregar. Viene con el nombre del cliente y es opcional.

### 24.5 Datos y API

- **`service_order_estimates`:** una fila por valor, con monto, nota, motivo, autor y fecha. Es inmutable: el valor vigente es la última fila. `FINAL_APPROVED` guarda la aprobación al entregar.
- **`service_orders."pickupName"`:** quién recogió. Vacío en lo entregado antes.
- `POST /api/service-orders/:id/estimate` con `operationId`, `expectedVersion`, `amount`, `note` y `reason`; idempotente. Al recibir, `estimate: { amount, note }`. Al entregar, `pickupName` y `confirmFinalValue`.
- Rechazos: `SERVICE_ESTIMATE_TYPE`, `SERVICE_ESTIMATE_UNCHANGED`, `SERVICE_ESTIMATE_REASON` y `SERVICE_ESTIMATE_APPROVAL`.
- **Privacidad:** la nota, el motivo y quién recogió se borran con «Anonimizar cliente» y al cerrar la cuenta. El monto se conserva. Los recibos de idempotencia solo guardan ids.

### 24.6 Versiones mezcladas durante el despliegue

- **API nueva con panel anterior:** todo sigue igual y sus dos botones descargan el informe nuevo. Ese panel no conoce el estimado. Solo si una orden **ya tiene** estimado (puesto con el panel nuevo) y se entrega por más, recibe el rechazo con su explicación: se recarga la página.
- **Panel nuevo con API anterior:** no muestra ni envía el estimado ni quién recoge, porque la API lo anuncia en `GET /service-orders/settings` (`estimates: true`). El informe dice «Esto se está publicando».

### 24.7 Límites

- Sin firma digital: las firmas son líneas para firmar en papel.
- El informe no es una factura electrónica.
- Un estimado no se borra: se cambia, con su motivo.
- La lista muestra el estimado; no se filtra por él.
