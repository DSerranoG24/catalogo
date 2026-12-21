# Diseño: inicio de sesión y logo (noviembre de 2026)

Maquetas aprobadas, que mandan en lo visual: [escritorio](login-escritorio.png) y [móvil](login-movil.png).

Implementación:
- Pantalla: `catalog-generator/app/login/page.tsx`.
- Decoración: `catalog-generator/components/auth/LoginDecor.tsx`, con las ondas y el subrayado. Toda la decoración es `aria-hidden` y no tiene animación.
- Logo: `catalog-generator/components/brand/BrandLogo.tsx` y `catalog-generator/public/brand/icon*.svg`.

Comprobación: `npm.cmd run test:login-browser`, desde `C:\` en mayúscula. Comprueba campos, atributos, modos, Google, alerta de error, orden de teclado, contraste, objetivos táctiles y desbordamiento entre 320 y 1440 px. Con `LOGIN_SCREENSHOTS=<carpeta fuera del repo>` guarda capturas a 375 y 1440 px.

## Tokens `--vy-*`

Se **añadieron** a `catalog-generator/app/globals.css` sin sustituir ningún token existente (`--brand-*`, `--surface-*`, etc.). Por ahora solo los usan `/login` y `BrandLogo`; el resto de la app conserva su paleta verde.

| Token | Valor | Uso | Contraste medido |
| --- | --- | --- | --- |
| `--vy-navy-900` | `#011C4F` | Inicio del degradado del panel de marca | Blanco 16,4:1 |
| `--vy-navy-700` | `#002971` | Tramo medio del degradado | Blanco 13,5:1 |
| `--vy-blue-700` | `#0341BD` | Hover del botón principal | Blanco 8,42:1 |
| `--vy-blue-600` | `#0450E5` | Botón principal, pestaña activa, enlaces, «ya» del logo en claro | Blanco sobre él 6,39:1; él sobre blanco 6,39:1 |
| `--vy-blue-500` | `#0760ED` | Círculos de los iconos de los puntos clave | Blanco 5,38:1 |
| `--vy-blue-400` | `#178DFF` | «en orden.» y «ya» del logo sobre oscuro | Sobre navy-900 4,91:1; sobre navy-700 4,04:1 (texto grande, mínimo 3:1) |
| `--vy-blue-100` | `#DCE6FF` | Texto de apoyo sobre el panel oscuro | Sobre navy-700 10,8:1 |
| `--vy-page` | `#E3EBFE` | Fondo exterior | — |
| `--vy-surface-soft` | `#F1F4FA` | Pestaña inactiva | — |
| `--vy-text` | `#0B1B3F` | Títulos y etiquetas | Sobre blanco 16,9:1 |
| `--vy-text-muted` | `#4A5878` | Subtítulo, pestaña inactiva, nota de la cookie | Sobre blanco 7,10:1; sobre `--vy-surface-soft` 6,44:1 |
| `--vy-text-subtle` | `#5A6785` | Placeholders y «(opcional)» | Sobre blanco 5,66:1 |
| `--vy-border` | `#CBD5E6` | Separadores y borde del grupo de pestañas (decorativos) | 1,48:1, sin función de identificación |
| `--vy-field-border` | `#8592AD` | Borde de los campos | Sobre blanco 3,13:1 (mínimo para controles: 3:1) |

## Logo «V de 2 barras»

- `icon.svg` (fondo claro): las barras exteriores en `#0450E5` (6,39:1 sobre blanco) y la barra interior, más clara, en `#2E7CF6` (3,94:1).
- `icon-dark.svg` (fondo oscuro): las exteriores en `#2F7BFF` (4,22:1 sobre navy-900) y la interior en `#7DB4FF` (7,69:1).
- `viewBox` de 96×96 y tres paralelogramos planos que forman «V/». Las barras miden unos 3 px a 16 px de tamaño y siguen separadas.
- El wordmark es «Vitrinaya», con V mayúscula y peso 700. «ya» va en `--vy-blue-600` sobre claro y en `--vy-blue-400` sobre oscuro, y el resto en `--vy-text` o blanco. Ya no usa el coral.
- La API de `BrandLogo` no cambia (`variant`, `theme`, `iconSize`, `nameRatio`, `gapSize`, `className`), y sigue siendo un `role="img"` con `aria-label="Vitrinaya"`.
- Consumidores afectados: `/login`, la cabecera del panel (`app/dashboard/layout.tsx`) y la cabecera y el pie de la página de inicio (`app/page.tsx`).
- El favicon (`app/icon.svg`) no se cambió: quedó fuera de alcance.

## Armazón del panel (menú lateral, cabecera y barra móvil)

Referencia visual: `inicio-escritorio.png`, la maqueta de Inicio. Pendiente de copiar a esta carpeta. De ella se implementan el menú, la cabecera y la pantalla de Inicio descrita en la sección siguiente.

**Rutas del panel (25/11/2026; Catálogo y Pedidos desde C-6):**

| Ruta | Pantalla |
| --- | --- |
| `/dashboard` | Inicio (mínimo) |
| `/dashboard/ventas` | Vender |
| `/dashboard/ventas/pedidos` | Pedidos de la tienda |
| `/dashboard/inventario`, `/hoja`, `/lotes` | Inventario |
| `/dashboard/catalogo` | Catálogo: diseño de la tienda |
| `/dashboard/catalogos/...` | Redirige a `/dashboard/catalogo` |
| `/dashboard/cuenta/negocio` | Ajustes → Mi negocio (C-7) |
| `/dashboard/cuenta` | Ajustes → Cuenta |

**Configuración:** `catalog-generator/lib/panel-navigation.ts`, `PANEL_NAVIGATION`. Cada entrada tiene `id`, `label`, `href`, `icon` (lucide), `group`, `enabled` y `mobileBar`.

| Entrada | Grupo | Ruta | Habilitada | Barra móvil |
| --- | --- | --- | --- | --- |
| Inicio | — | `/dashboard` | Sí | Sí |
| Vender | Día a día | `/dashboard/ventas` | Sí | Sí |
| Inventario | Productos | `/dashboard/inventario` | Sí | Sí |
| Catálogo | Productos | `/dashboard/catalogo` | Sí | No (va en «Más») |
| Gastos | Dinero | `/dashboard/gastos` | Sí (F1a y F1b) | No (va en «Más») |
| Cartera | Dinero | `/dashboard/cartera` | Sí (F2-4b) | Sí |
| Ajustes | Análisis | `/dashboard/cuenta/negocio` | Sí | No (va en «Más») |

- Servicio técnico y Reportes no tienen ruta y no figuran en la configuración.
- La barra móvil tiene una columna por entrada más «Más» (con Cartera: Inicio, Vender, Inventario, Cartera y Más), siempre en una sola fila.
- Los grupos sin entradas habilitadas no se muestran.
- Apagar un módulo es cambiar `enabled`, sin tocar el layout.
- Inicio solo está activo en `/dashboard`; el resto también en sus subrutas.

**Comportamiento:**
- **Escritorio (≥ lg):** menú lateral fijo de 256 px con degradado `--vy-navy-900` → `--vy-navy-700`.
  - La entrada activa va en `--vy-blue-600` con `aria-current="page"`.
  - Al pie, una tarjeta decorativa sin enlaces.
- **Cabecera:**
  - Menú de avatar con la inicial del nombre o, si no hay nombre, del correo. Al abrirlo muestra nombre y correo, «Ajustes» y «Cerrar sesión». Escape lo cierra y devuelve el foco; también se cierra al hacer clic fuera.
  - Botón «Nueva venta» que lleva a `/dashboard/ventas`. Se oculta en Vender y en Inicio, que ya tiene el suyo, y en móvil, donde Vender está en la barra.
- **Móvil (< lg):** cabecera con el logo y el avatar, y barra inferior fija con Inicio, Vender, Inventario y «Más».
  - «Más» abre una hoja (Radix Dialog, con foco atrapado y Escape) con el resto de entradas y «Cerrar sesión».
  - La barra respeta `env(safe-area-inset-bottom)`, y el contenido lleva un relleno inferior para no quedar tapado.
- **Accesibilidad:**
  - `<nav aria-label="Principal">`: solo uno visible a la vez.
  - «Saltar al contenido» como primera parada de Tab, hacia `#contenido`.
  - Objetivos de al menos 44 px.
  - Contraste: activo 6,39:1, inactivo 11,29:1 y títulos de grupo 7,89:1 sobre `--vy-navy-700`.
- **Cerrar sesión:** el panel entero usa el cierre que espera al servidor y muestra un error en `role="alert"` si falla. Es el comportamiento que antes tenía solo la lista de catálogos.

## Pantalla de Inicio (`/dashboard`)

Las cifras vienen de `GET /api/dashboard/summary` ([contrato y definiciones](../dashboard-summary.md)).
- **Validación:** `parseDashboardSummary`, en `catalog-generator/lib/dashboard-ui.mjs`. Si la respuesta no cumple el contrato, se trata como error.
- **Importes:** se formatean con BigInt, sin pasar por `Number`:
  - en las tarjetas, completos hasta $ 999.999 y después «$ 3,2 M» (un decimal, redondeo al alejarse de cero);
  - en las barras, «620K» o «3,2M».

| Bloque | Se muestra cuando | Depende de |
| --- | --- | --- |
| Saludo, fecha larga (Bogotá) y «Nueva venta» | Siempre | Sesión. La cabecera oculta su propio «Nueva venta» en Inicio. |
| Acciones rápidas | Siempre | En el orden de la maqueta: «Registrar gasto» solo con la entrada Gastos habilitada; «Registrar abono» (F2-4c) → Cartera (`?abonar=elegir`: pide elegir al cliente y pone el foco en el buscador), solo con la entrada Cartera habilitada y el bloque `receivables` del resumen; «Agregar producto» → Inventario. |
| Primeros pasos | Si falta alguna tarea de `setup` | Inventario, catálogo publicado y primera venta, cada una con su enlace y su estado «Hecho» o «Pendiente». |
| Selector de periodo (R2b) | Con el bloque `period`; una API sin él lo oculta y las tarjetas quedan como antes («Ventas hoy», «Utilidad del mes», «Gastos del mes») | Hoy (por defecto), Ayer, 7 días, Este mes, Mes pasado y Fechas (desde y hasta, con «Aplicar»). Al lado, los días que se muestran. La elección se recuerda en `localStorage` (`catalogo-periodo-inicio`), sin guardar nada en el servidor. |
| Ventas (azul) | Siempre | `period.salesTotal` y su comparación; minigráfica de `salesSeries` solo en «Hoy». |
| Utilidad (verde) | Siempre | `period.grossProfit`, con «Después de gastos» (`netProfit`) debajo. Toda la tarjeta abre el desglose: ventas, costo, utilidad bruta, gastos y utilidad neta, con una línea de explicación cada uno. Con ventas sin costo: «N ventas sin costo: la utilidad puede verse más alta» → Inventario. |
| Gastos (violeta) | `modules.expenses` **y** la entrada Gastos habilitada en `panel-navigation` | `period.expensesTotal` y su comparación. |
| Te deben (naranja, F2-3) | Con el bloque `receivables` del resumen; una API sin él la oculta | `receivables.debtTotal`; debajo «Vencido: $X» en rojo si es mayor que 0 (si no, «Nada vencido») y «n clientes te deben». Va entre Utilidad y Gastos, como en `inicio-escritorio.png`. Sin minigráfica (no hay serie). Desde F2-4b toda la tarjeta lleva a Cartera. Con cuatro tarjetas: una fila desde 1024 px, 2×2 a 768 px y apiladas a 375 px. |
| Requiere tu atención | Siempre | Filas de pagos vencidos («n pagos vencidos») y por vencer en 7 días («n pagos vencen esta semana»), ambas con «Ver» → Gastos, solo con `modules.scheduledExpenses` y la entrada Gastos habilitada (F1b). Primero «n cuentas vencidas» (F2-3, `receivables.overdueCount`) con «Cobrar» → Cartera filtrada por vencidos (F2-4b). Después, stock bajo y agotados (→ Inventario) y pedidos nuevos («Revisar»: al único catálogo, o a la lista si hay varios). Las filas en 0 se ocultan; si todas son 0, «Todo en orden». Los equipos no existen. «Ver todos» no se implementa. |
| Ventas de la semana | Siempre | `salesSeries`. Selector de 7/30/90 días que vuelve a pedir el resumen con `?days=`. Etiquetas por barra solo con 7 días; el valor de cada día aparece al pasar el cursor o con las flechas; hay una tabla oculta como alternativa. |
| Últimos movimientos | Siempre | `recent` (hasta 5), con insignia de estado, cliente o «Sin cliente», hora o fecha y total. Desde F2a-3b cada fila abre su venta en Historial (`/dashboard/ventas/historial?venta=<id>`); la cabecera lleva «Ver ventas» a la lista. |
| Pie | Siempre | «Conectado» o «Sin conexión» según la última petición, y «Última actualización» con la hora de `generatedAt` en Bogotá. |

**Generación de pagos programados (F1b, corrección A):** con la entrada Gastos habilitada, Inicio llama a `POST /api/expenses/scheduled/sync` antes de leer el resumen, que sigue siendo de solo lectura. Si `sync` falla, el resumen se carga igual con un aviso discreto (`role="status"`): «No pudimos actualizar los gastos fijos; los avisos de pagos pueden estar incompletos» (corrección C).

**Comparaciones (R2b, también en Gastos):** con el periodo anterior en 0, «Sin datos para comparar». Si el cambio pasa de 999 % o el periodo anterior fue una pérdida, se muestra la diferencia en pesos («+$ 1,2 M vs ayer») y no un porcentaje.

**Estados:**
- **Carga:** esqueletos del tamaño final.
- **Error sin datos previos:** mensaje y «Reintentar».
- **Error con datos previos:** aviso con «Reintentar», manteniendo las últimas cifras.
- **Pestaña que recupera el foco:** vuelve a pedir el resumen, como máximo una vez por minuto.
- **Cambio de rango:** las respuestas tardías de un rango anterior se descartan.

**Pruebas:**
- `scripts/verify-dashboard-ui.mjs` (dentro de `npm test`): formateadores, comparaciones y validador.
- `npm.cmd run test:dashboard-browser`: escenarios con el doble del endpoint.

## Página de Gastos (`/dashboard/gastos`)

Referencia visual: [`gastos.png`](gastos.png). Se implementa con F1a ([contrato v1.2](../expenses-contract.md)) y F1b, gastos fijos y pagos programados ([contrato F1b](../expenses-f1b-contract.md)). Las cifras vienen de `GET /api/expenses/overview` ([definiciones](../expenses-overview.md)); la lista, de `GET /api/expenses`; la tarjeta «Gastos fijos», de `GET /api/expenses/scheduled`.

**Orden de carga (F1b, correcciones A y C):** la página llama primero a `POST /api/expenses/scheduled/sync` (idempotente) y después lee cifras, lista y pagos. Las lecturas nunca generan. Si `sync` falla, la página muestra lo que ya existe y un aviso discreto con «Reintentar»; reintentar con éxito vuelve a leer.

| Bloque | Qué muestra | Depende de |
| --- | --- | --- |
| Cabecera | Fila 1: icono violeta en mosaico, «Gastos» y «Lo que cuesta mantener tu negocio» a la izquierda; a la derecha, juntos y sin partirse, el selector de mes ‹ Mes AAAA › (hasta 12 meses después del actual) y «Registrar gasto», como en la maqueta. Fila 2: «Programar pago» y «Categorías» como botones secundarios compactos, alineados a la derecha en escritorio y lado a lado en móvil. Así «Registrar gasto» nunca baja sola de línea entre 1024 y 1280 px | F1a, F1b |
| Gastos del mes (violeta) | Total vigente del mes, comparación con el mes anterior, «n registros · m anulados (no suman)» y minigráfica por día, con una tabla oculta como alternativa | `overview`: `total`, `count`, `voidedCount`, `previousMonth`, `days` |
| Fijos pagados (azul) | «n de m», «$ X pagados» y barra de progreso (`role="progressbar"`). Sin fijos en el mes: «0 de 0 · Sin gastos fijos este mes» | `overview.scheduled.fixed` |
| Variables (verde menta, sin el verde antiguo) | Total y número de gastos vigentes del mes que no vienen de un pago programado | `overview.variable` |
| Próximos pagos (naranja) | Monto previsto de lo que vence entre hoy y hoy + 7, «n en los próximos 7 días» y «n sin monto». Aclara «Previsto: no suma hasta pagarlo». Siempre desde hoy, sea cual sea el mes que se vea | `overview.scheduled.upcoming` |
| Vencidos (rojo) | Franja bajo las tarjetas, solo si hay: «Vencidos: n pagos · $ X previstos · n sin monto» y «Ver vencidos», que lleva el foco a la tarjeta «Gastos fijos». Relativo a hoy en cualquier mes | `overview.scheduled.overdue` |
| Filtros | Chips «Todos», «Fijos» (`origin=fixed`) y «Anulados», y buscador «Buscar gasto, categoría o nota» | La búsqueda filtra la lista del mes y carga sus páginas restantes (hasta 20 de 25) para que el resultado sea completo; si no alcanza, lo avisa |
| Gastos de {mes} | Lista agrupada por día con mosaico de categoría, descripción, insignia «Fijo» (gasto creado al pagar un gasto fijo), categoría, pastilla del medio de pago y monto. Los anulados aparecen atenuados y tachados, con la pastilla «Anulado» y su motivo. «Más gastos» carga la página siguiente | F1a `GET /expenses` |
| Detalle (diálogo) | Las acciones de F1a: reclasificar, anular con o sin reemplazo, e historial. Si el gasto viene de un pago programado, lo dice y avisa de que anularlo sin reemplazo devuelve el pago a pendiente | F1a, F1b |
| ¿En qué se va la plata? | Barras violeta por categoría con monto y porcentaje calculados en el servidor; las archivadas se marcan «(archivada)» | `overview`: `byCategory` |
| Gastos fijos (columna derecha) | Ocurrencias de gastos fijos y pagos únicos con vencimiento en el mes (en el mes actual, hasta hoy + 7 si pasa del fin de mes), más todos los vencidos. Primero los vencidos, luego los pendientes por fecha y al final los pagados. Cada fila: mosaico, descripción (insignia «Único» si no es fijo), «Día 28 · $ 110.000» (o «monto por definir»), estado «Pagado» (verde), «Vence hoy / mañana / en n días» (naranja, hasta 7 días), «Vencido hace n días» (rojo) o «Por pagar» (gris), y «Marcar pagado» en los pendientes. «Administrar» abre la gestión de fijos. En un mes futuro: «Previsto del mes: $ X · n pagos · n sin monto», los pagos ya generados de ese mes con sus acciones y las fechas «Proyectado» (borde discontinuo, sin acciones) de los fijos activos | `GET /expenses/scheduled`, `overview.scheduled.planned` y `projected` |
| Mes futuro | «Gastos del mes», «Fijos pagados» y «Variables» muestran «$ 0 · Mes futuro»; la lista dice «Mes futuro: todavía no hay gastos» y no se pide al servidor | `overview.future` |
| Opciones de un pago (diálogo) | Datos del pago; en pendientes, «Marcar pagado», «Reprogramar» (nueva fecha desde hoy y monto previsto) y «Omitir este pago» (motivo opcional, definitivo); en pagados, «Ver el gasto registrado» | `PATCH /expenses/scheduled/:id`, `/cancel` |
| Marcar pagado (diálogo) | Monto precargado con el previsto y editable con separador de miles, aviso si difiere del previsto, fecha de pago (hoy por defecto, nunca futura), medio de pago, nota con «Otro» y referencia opcional | `POST /expenses/scheduled/:id/pay` |
| Programar pago (diálogo) | Monto previsto opcional, vencimiento (hoy o después, hasta un año), categoría, descripción, medio de pago habitual y proveedor. «Repetir» lo convierte en gasto fijo: cada 1 a 12 semanas, meses o años, con fecha final opcional y la nota de que una quincena son dos fijos mensuales | `POST /expenses/scheduled` o `POST /expenses/recurring` |
| Administrar gastos fijos (diálogo) | Fijos activos y en pausa con frecuencia, monto estimado, categoría y próxima fecha. «Editar» (descripción, monto estimado, categoría y frecuencia; se aplica a las próximas fechas pendientes no editadas a mano), «Pausar», «Reanudar» y «Terminar» (con confirmación). Debajo, plegada, «Terminados (n)», de solo lectura, con nombre, frecuencia, monto, categoría y fecha de fin; no aparece si no hay ninguno | `/expenses/recurring?status=all` |
| Registrar gasto (diálogo) | El formulario de F1a con monto grande, fecha, categoría, medio de pago, nota con «Otro», descripción, proveedor y referencia | F1a |
| Categorías (diálogo) | Crear, renombrar, ordenar, archivar y reactivar | F1a |
| Pie | «Tu negocio está seguro con Vitrinaya», «Conectado» o «Sin conexión», y la hora de `generatedAt` en Bogotá | `overview` |

Los pagos programados nunca suman en «Gastos del mes», «Variables» ni en la utilidad de Inicio: solo cuenta el gasto que se crea al marcarlos pagados.

**Ocultos hasta F1c o después:** el chip «Con soporte» y el clip de soporte (F1c), y el chip «Variables» (la API no filtra por origen variable). «Exportar» llega con Reportes. La campana no se muestra porque no existen notificaciones.

**Diferencias con la maqueta:**
- «Variables» y «Próximos pagos» no tienen minigráfica: el resumen no trae su serie diaria.
- «Vencidos» es una franja roja bajo las tarjetas y no una quinta tarjeta, para no romper la rejilla de 4.
- El número de registros y de anulados pasa a una línea de «Gastos del mes».
- «Programar pago» y «Categorías» van en una segunda fila de la cabecera, como botones secundarios compactos.
- La cabecera del panel conserva «Nueva venta».
- Categoría y medio de pago son listas desplegables nativas, no fichas.
- El detalle, el registro, la programación y el pago se abren en diálogos.

**Móvil:** las cifras se apilan, la lista ocupa todo el ancho, la tarjeta «Gastos fijos» queda debajo de «¿En qué se va la plata?» con el estado y «Marcar pagado» bajo el texto, y «Registrar gasto» queda fijo sobre la barra inferior, respetando el área segura.

**Pruebas:**
- `npm.cmd run test:expenses-browser`: flujo de F1a y de F1b (programar único y recurrente, marcar pagado con otro monto y respuesta perdida, vencidos, reprogramar, omitir, anular el gasto pagado, administrar, fallo de `sync`), sin verde antiguo y sin desbordes de 320 a 1440 px.
- `scripts/verify-expenses-ui.mjs`: helpers, validadores de `overview`, de pagos y de fijos, formularios de programar y pagar, y contraste de las pastillas.

## Tema del panel (`.vy-theme`) y campo de monto

**Tema.** Los componentes compartidos (`Button`, `Input`, `Dialog`, `AlertDialog` y el `select` de Ventas) leen variables como `--color-primary`, `--field-focus` o `--border-normal`. La clase `.vy-theme` (`app/globals.css`) las redefine con la paleta nueva solo donde se aplica, de modo que la variante por defecto de `Button` no cambia y las pantallas sin rediseñar conservan el verde.

| Variable | Con `.vy-theme` |
| --- | --- |
| `--color-primary` / `--color-primary-hover` | `--vy-blue-600` / `--vy-blue-700` (botón principal) |
| `--field-focus`, `--field-focus-ring` | `--vy-blue-600` y `rgb(4 80 229 / 25%)` (anillo de foco) |
| `--field-border`, `--border-strong` | `--vy-field-border` (`#8592AD`, 3,13:1) |
| `--border-normal` | `#A9B5CC` (borde gris azulado de los botones secundarios) |
| `--border-subtle`, `--surface-sunken` | `--vy-border`, `--vy-surface-soft` |
| `--text-primary`, `--text-secondary`, `--text-muted` | `--vy-text`, `--vy-text-muted`, `--vy-text-subtle` |
| `--status-error-text` / `--status-error-surface` | `#B42318` / `#FEF3F2` (acciones destructivas: blanco sobre rojo, 6,0:1) |
| `--brand-emerald`, `--brand-forest` | `--vy-blue-600`, `--vy-text` (por si un componente los usa directamente) |

**Dónde se aplica:**
- en el `<main>` de Gastos y en sus diálogos propios;
- en `AlertDialog` y `Dialog` con `theme="panel"`, una prop opcional que hace falta porque esos diálogos se pintan en un portal fuera de la página. Sin la prop no cambian.

`test:expenses-browser` comprueba con estilos calculados que no queda ningún color de la paleta verde antigua en la página ni en los diálogos de registrar, detalle, reclasificar, anular, categorías y archivar. Antes inserta un elemento verde de control que el escaneo debe detectar.

**Siguen con el verde (sin rediseñar):**
- Catálogos (lista, crear y espacio de trabajo: productos, pedidos, reseñas, banners y ajustes del catálogo);
- Inventario (incluidas hoja y lotes);
- Ajustes/Cuenta (cierre de cuenta, con el aviso de dinero abierto de F2a-3b) y el enlace «Volver a catálogos»;
- el aviso de verificación de correo, común a todo el panel, también encima de Gastos;
- Admin;
- las páginas públicas (inicio y catálogo).

**Campo de monto («Registrar gasto» y el reemplazo al anular).** Muestra separadores de miles colombianos mientras se escribe (`12.345`, `1.250.000`) con `formatAmountInput` (`lib/expenses-ui.mjs`):
- Solo admite dígitos. Al pegar, «12.345» y «12345» dan lo mismo.
- Una coma decimal (`1,5`) se deja tal cual para que la validación la rechace en lugar de adivinar.
- El cursor queda tras el mismo dígito al editar en medio, y borrar un punto borra el dígito vecino.
- La API recibe el mismo entero sin separadores que antes, y siguen el límite de $ 1.000.000.000.000 y el nombre accesible «Monto en pesos».

**Inicio: rejilla de cifras.** Las columnas siguen a las tarjetas visibles:

| Ancho | Con 2 tarjetas | Con 3 tarjetas |
| --- | --- | --- |
| Móvil | 1 columna | 1 columna |
| Tablet (≥ `sm`) | 2 columnas | 2 columnas (2 + 1) |
| Escritorio (≥ `lg`) | 2 en una fila | 3 en una fila |

## Vender › Nueva venta (`/dashboard/ventas`, F2a-3a)

Referencia visual: [`vender-escritorio.png`](vender-escritorio.png). El cobro usa la API de pagos de F2a-2b ([contrato, sección 17](../sales-payments-cartera-contract.md#17-api-f2a-2b-implementada)). Código:
- `catalog-generator/components/sell/`: `SellPanel`, `ProductGrid`, `PaymentBox`, `CustomerField` y `useSellDraft`;
- `catalog-generator/lib/pos-ui.mjs`: lógica de cobro, sin red;
- los mensajes de error, en `lib/sales-ui.mjs`.

| Bloque | Qué muestra | Depende de |
| --- | --- | --- |
| Cabecera | Mosaico azul con carrito, «Vender», «Selecciona productos y arma tu venta» y las pestañas **Nueva venta**, **Pedidos** (→ `/dashboard/ventas/pedidos`, desde C-6) e **Historial** (→ `/dashboard/ventas/historial`, [diseño nuevo desde F2a-3b](#vender--historial-y-detalle-de-la-venta-dashboardventashistorial-f2a-3b)). Con el menú lateral común | — |
| Buscador | «Buscar por nombre o SKU», atajo **F1** | `GET /inventory/items?q=` (primeros 24) |
| Productos | Tarjetas con miniatura, nombre, SKU, precio y **un solo dato de disponibilidad**: «n disponibles» (azul), «Quedan n» (naranja; ≤ 3 o ≤ el mínimo) o «Agotado» (rojo). Botón +; en el ticket: borde azul, check, «En el ticket: n» y − n +. Si el ticket pide más de lo que hay, la tarjeta vuelve a mostrar «Agotado» o «Quedan n». Sin precio o agotado: + desactivado con el motivo en su nombre accesible. Tarjeta punteada «Producto nuevo · Agregar al inventario» → Inventario | Inventario y ficha comercial |
| Ticket | «Borrador guardado» y el cliente opcional («Buscar o crear»: busca con Enter; + crea con nombre y teléfono). Líneas con miniatura, precio c/u, descuento por unidad (plegable), − n + (hasta la existencia), subtotal y papelera. **Total grande del servidor**: mientras el borrador se guarda dice «Calculando…» y no se puede cobrar | Borrador: `POST /sales` y `PATCH /sales/:id`; clientes: `GET`/`POST /customers` |
| ¿Cómo pagó? | Efectivo, Transferencia (Nequi, Daviplata o banco), Tarjeta y «Saldo a favor» (solo si el cliente tiene; se ve bajo el cliente). Cada toque añade una fila con lo que falta. Efectivo con «Recibido» y «Cambio». Estado «Falta $ X», «Completo» o «Sobran $ X». **Sin fiado** (F2) | `GET /customers/:id/credit` |
| Acciones | «Cobrar y entregar · $ total» (solo con el pago completo; si no, dice por qué), «Guardar borrador» y «Confirmar, entregar después» (con anticipo opcional, de 0 al total) | `POST /sales/:id/confirm` |
| Al terminar | «Venta entregada · $ total · Cambio $ X» o «Venta confirmada · $ total», con lo pagado y lo que falta, y «Nueva venta», que recibe el foco | Respuesta de `confirm` |
| Barra inferior | «Sistema en línea» o «Sin conexión», «Ventas hoy» y «Atajo: F1 para buscar» | `GET /dashboard/summary` |

**Cobrar y entregar: una sola llamada de cobro.**
1. Se espera a que el borrador esté guardado (`PATCH` con `expectedVersion`), para que el total sea el del servidor.
2. Una única llamada `POST /sales/:id/confirm` con `deliverImmediately: true`, `payments` y, si aplica, `customerCreditAmount`. La API confirma, descuenta existencias, registra los pagos y entrega en una transacción.

Si se pierde la respuesta, «Reintentar» reenvía la misma `operationId` con una `requestId` nueva, y el recibo responde sin repetir nada. «Confirmar, entregar después» es la misma llamada con `deliverImmediately: false`. Enviar siempre `payments` (aunque esté vacío) hace que la venta registre sus pagos (`TRACKED`).

**Borrador:**
- El ticket se guarda solo en un borrador del servidor, 450 ms después del último cambio.
- Cada intención conserva su `operationId`: crear, una vez por ticket; editar, una por contenido y versión.
- Si otra pestaña cambió el borrador, se relee y se vuelve a guardar el ticket de la pantalla.
- El id del borrador se recuerda en el navegador: al recargar, el ticket vuelve si sigue siendo borrador.
- «Guardar borrador» lo deja en Historial y empieza un ticket nuevo.
- Un ticket vacío no borra el borrador: la API exige al menos una línea.

**Errores:** los de F2a-2b que pueden salir aquí tienen mensaje en español: `SALE_BALANCE_DUE`, `PAYMENT_EXCEEDS_BALANCE`, `CREDIT_INSUFFICIENT`, `CUSTOMER_REQUIRED_FOR_CREDIT`, `LEGACY_SALE_PAYMENTS_UNSUPPORTED`, `INVALID_PAYMENT_STATE`, `INVALID_PAYMENT_INPUT`, `INVALID_SALE_INPUT`, `CREDIT_ALREADY_USED` y `CUSTOMER_CHANGE_BLOCKED`, además de los de Ventas (`STOCK_INSUFFICIENT`, `VERSION_CONFLICT`…). Con `STOCK_INSUFFICIENT`, «Entendido» recarga los productos y la línea afectada dice «Agotado» o «Solo quedan n».

**Móvil (< `lg`):** productos arriba. El ticket es una hoja inferior (Radix, foco atrapado, Escape) que se abre desde una barra fija sobre la navegación inferior, con el número de productos y el total del servidor. Las pestañas pierden el icono para caber en 320 px.

**Diferencias con la maqueta:**
- Sin cabecera propia: logo, eslogan, «Inventario ▾», campana y «Bodega: Principal» no están; se usa el menú lateral común.
- **«Fiado» (F2-4a):** cuarto botón, con el icono de apretón de manos de la maqueta. Solo aparece si la API tiene el fiado (`GET /receivables/settings` responde). Añade una fila «Fiado» con lo que falta (no es un pago), exige cliente («Buscar o crear cliente» lleva al buscador) y muestra «Plazo (días)» con el del negocio y «Vence el dd/mm/aaaa». En la columna del ticket (22–27 rem) los cuatro botones van en 2 × 2; en una fila solo desde 28 rem, porque «Transferencia» no cabe. Con cupo superado, aviso naranja «Supera su cupo de fiado · Cupo $X, debe hoy $Y, quedaría debiendo $Z» con «Volver» y «Fiar de todas formas».
- Ocultos hasta su fase: atajo F2 y recibos (F5b). Los chips de categoría y el icono del lector llegaron con [I-7](#vender-con-variantes-categorías-escáner-y-servicios-i-7). La insignia de pedidos nuevos en «Pedidos» no se muestra.
- **Fotos (desde I-7):** las tarjetas y las líneas del ticket muestran la foto firmada (`imageUrl`) de la variante o de su referencia; sin foto, la inicial del producto en un mosaico azul.
- **Un solo dato de disponibilidad**, en vez de la pastilla «Stock: n» más «n disponibles».
- En el ticket, cada línea ocupa dos filas (nombre y papelera; cantidad y subtotal), para caber en la columna de 22 a 27 rem. Desde [V-1](#precio-rebajado-con-motivo-v-1), el precio del producto se toca para rebajarlo con motivo (ya no hay desplegable «Descuento por unidad»).
- «Guardar borrador» y «Confirmar, entregar después» son dos botones secundarios lado a lado, no enlaces de texto, para tener objetivos de 44 px.
- El método «Transferencia» elige Nequi, Daviplata o banco dentro de su fila.

**Pruebas:**
- `scripts/verify-pos-ui.mjs`, dentro de `npm test`: falta y completo, cambio, filas por método, saldo a favor no mayor que lo disponible, cuerpo de `confirm`, disponibilidad y validadores.
- `npm.cmd run test:sell-browser`, desde `C:\` en mayúscula. Con `SELL_SCREENSHOTS=<carpeta fuera del repo>` guarda capturas a 375, 1132 y 1440 px. Cubre:
  - venta en efectivo con cambio y pago mixto efectivo + Daviplata;
  - saldo pendiente que bloquea «Cobrar y entregar», y confirmar con anticipo;
  - saldo a favor, y crear cliente;
  - `STOCK_INSUFFICIENT`, y respuesta perdida con «Reintentar» sin duplicar;
  - borrador que sobrevive a recargar;
  - F1, Tab y Escape;
  - sin verde antiguo (con control positivo);
  - sin desbordes de 320 a 1440 px, y la hoja móvil.

**Correcciones de F2a-3b (bloque A):**
- «Crear cliente» pone Nombre y Teléfono uno debajo del otro, a todo el ancho de la columna del ticket; antes, a 1110 px, Teléfono se salía del panel.
- La rejilla de medios de pago y las filas de `PaymentBox` dependen del ancho de su propia columna (consultas de contenedor `@container`), no del de la ventana.
- «Pagar el total» aparece cuando los pagos superan lo que se debe y los recorta a ese importe.
- Tras cobrar, las tarjetas («Quedan n», «Agotado») y «Ventas hoy» cambian al momento con las líneas que confirmó el servidor, y después se vuelven a leer; gana la respuesta más reciente.
- «Venta confirmada» enlaza a su detalle en Historial para cobrar el resto.

## Vender › Historial y detalle de la venta (`/dashboard/ventas/historial`, F2a-3b)

Sustituye a la vista anterior de Ventas. Usa `.vy-theme`, los tokens `--vy-*` y la cabecera de Vender (`components/sell/VenderHeader.tsx`) con la pestaña **Historial** activa. Código:
- `components/history/HistoryPanel.tsx` (lista y filtros) y `SaleDetailPanel.tsx` (detalle y acciones);
- `lib/sale-detail-ui.mjs`: validación del bloque `payments`, acciones por estado, libro de pagos, filtros y motivos, sin red;
- `lib/account-closure-ui.mjs`: aviso del cierre de cuenta.

| Bloque | Qué muestra | Depende de |
| --- | --- | --- |
| Lista | Por venta: cliente (la copia guardada en la venta) o «Sin cliente», fecha, artículos, total, **pagado** y **saldo** (o «Por devolver»), y estado. Las ventas `LEGACY` llevan la etiqueta discreta «sin registro de pagos» y no muestran cifras de pago | `GET /sales` (las 50 más recientes, con `payments`) |
| Filtro de estado | Todos, Borrador, Confirmada, Entregada, **Devuelta parcialmente**, Devuelta y Cancelada | Estado mostrado (`displayStatus`) |
| Filtro de cliente | Sustituye a «Ventas vinculadas a un cliente». Busca clientes activos y archivados; al elegir uno, lista sus ventas con «Más ventas de este cliente» y completa cada fila con su detalle si no está entre las recientes | `GET /customers?status=all`, `GET /customers/:id/sales`, `GET /sales/:id` |
| Detalle (panel lateral) | Líneas guardadas, estado y etapa de cobro, total, valor devuelto y total vigente, pagado, saldo o por devolver, cambio entregado, **libro de pagos** (medio, monto, fecha; los anulados tachados con «Anulado · Motivo: …»), devoluciones con su motivo y el saldo a favor del cliente | `GET /sales/:id` |
| Enlace directo | `/dashboard/ventas/historial?venta=<id>` abre el detalle con el foco en su título; cerrarlo quita el parámetro. Lo usan Inicio, «Abrir Ventas» de un pedido convertido y «Venta confirmada» de Nueva venta | — |

**Acciones según el estado** (solo lo que ofrece la API de F2a-2b; el servidor vuelve a comprobarlo):

| Estado | Acciones |
| --- | --- |
| Borrador | «Continuar en Vender» (`/dashboard/ventas?borrador=<id>`): los borradores se editan y confirman en Nueva venta |
| `CONFIRMED` con saldo | «Cobrar y entregar · $ saldo» (`POST /sales/:id/deliver` con los pagos: cobra el resto y entrega en una operación) y «Registrar pago» (`POST /sales/:id/payments`, anticipo sin entregar) |
| `CONFIRMED` pagada, o `LEGACY` | «Entregar» (`deliver`, sin pagos en las `LEGACY`) |
| `CONFIRMED` | «Cancelar venta» con motivo. Con pagos: con cliente, lo pagado pasa a su **saldo a favor**; sin cliente, «Devolver ahora» (medio de pago) o «Dejarlo por devolver» |
| `DELIVERED` con unidades pendientes | «Registrar devolución» (revendibles, dañadas y motivo); sin cliente, el sobrante se devuelve ahora o queda por devolver; con cliente, pasa a saldo a favor |
| Con dinero por devolver (sin cliente) | «Devolver dinero» (importe, medio y **motivo obligatorio**) |
| Cliente con saldo a favor | «Devolver saldo a favor» (`POST /customers/:id/credit/refunds`, motivo obligatorio) |
| Pagos, usos de saldo y devoluciones vigentes | «Anular» con **motivo obligatorio**; nada se borra |
| `DELIVERED`: pagos y usos de saldo (F2a-3c) | Solo «**Anular y reemplazar**» (`POST /sales/:id/payments/:entryId/replace`): motivo, medio del pago correcto (Efectivo, Transferencia con Nequi / Daviplata / Banco, Tarjeta) y monto fijo igual al anulado; en efectivo, «Recibido (opcional)» y el cambio. El anulado queda tachado con su motivo y el nuevo debajo; el saldo no cambia |
| `DELIVERED` con saldo de anulaciones anteriores (F2a-3c) | «Registrar pago», limitado al saldo, solo para reparar; con saldo 0 no aparece |

Cada acción conserva su `operationId`: «Reintentar» reenvía la misma operación con otra `requestId` y el recibo responde sin repetirla. Tras cada acción la venta se vuelve a leer: todas las cifras son del servidor. Un pago mayor que el saldo no se puede enviar («Los pagos superan…») y se ofrece «Pagar el total». Si al recargar la acción ya no aplica (por ejemplo, la venta se entregó en otro dispositivo), su formulario se cierra.

**Pedidos (F2a-3c):** «Convertir a venta» ofrece «Crear borrador» y «Crear y confirmar (cobrar y entregar en Historial)»; ya no «Confirmar y entregar». Confirmar envía `payments: []` (anticipo de 0) y abre `/dashboard/ventas/historial?venta=<id>` con «Cobrar y entregar» a la vista.

**Venta no encontrada (F2a-3c):** `?venta=` con un id incompleto, o de una venta que no existe en la cuenta, muestra «No encontramos esa venta» en el panel.

**Móvil (< `lg`):** el detalle es una hoja (el `Sheet` de Gastos: anclada abajo por debajo de 640 px, centrada entre 640 y 1023 px). En escritorio es un panel a la derecha de 24 rem (28 rem desde `xl`), fijo al desplazarse, como el ticket.

**Cierre de cuenta (`/dashboard/cuenta`):** lee `GET /auth/close/preview` y, si hay algo abierto, muestra «Tu cuenta tiene dinero o entregas abiertas» con lo que te deben, lo por cobrar de ventas confirmadas, los saldos a favor, el dinero por devolver y las ventas sin entregar. «Cerrar cuenta» exige marcar «Revisé lo que queda abierto…» y envía `confirmOpenBalances: true`. Si el servidor responde 409 con cifras nuevas, se muestran y se pide confirmar otra vez. No se ofrece exportación (llega con F5). Esta pantalla conserva su estilo actual.

**Diferencias con lo pedido:**
- La lista general son las 50 ventas más recientes (límite de la API, sin paginación); para ver más de un cliente se usa su filtro, que sí pagina.
- El filtro de cliente completa cada fila con `GET /sales/:id` (como mucho 4 a la vez) porque `GET /customers/:id/sales` no trae líneas ni pagos.
- Cambiar el cliente de una venta confirmada (`POST /sales/:id/customer`) no se ofrece: no estaba en el alcance.

**Pruebas:**
- `scripts/verify-sale-detail-ui.mjs` (en `npm test`).
- `npm.cmd run test:sale-detail-browser` (`DETAIL_SCREENSHOTS=<carpeta>` guarda capturas a 375, 1132 y 1440 px; desde F2a-3c también «Anular y reemplazar», la reparación de saldos, la conversión de un pedido a 375 y 1440 px y «No encontramos esa venta»): anticipo → cobrar el resto y entregar, reintento sin duplicar, pago mayor que el saldo, anular con motivo, cancelar con y sin cliente, devolver dinero, devolución, `LEGACY`, filtros, enlace directo, hoja móvil, 320–1440 px sin desbordes con formularios abiertos, sin verde antiguo y el aviso de cierre (también tras un 409).
- `test:sales-browser` (ventas `LEGACY`: entregar, cancelar, devoluciones, conflictos) y `test:customer-sales-browser` (filtro de cliente) adaptadas a la pantalla nueva.

## R8 · Cartera (`/dashboard/cartera`, F2-4b)

Referencia visual aprobada por el dueño: [`cartera.png`](cartera.png). Contrato: [sección 23](../sales-payments-cartera-contract.md#23-página-cartera-y-cuenta-del-cliente-f2-4b). Código: `components/cartera/CarteraPanel.tsx` (página), `components/cartera/CustomerPanel.tsx` (cuenta del cliente) y `lib/cartera-ui.mjs` (reglas puras).

**Página:**
- Cabecera con icono verde, «Cartera · Fiados, abonos y deudas», la pestaña «Me deben» y «Registrar abono» (abre el abono del cliente abierto; sin cliente, pide elegirlo en la lista).
- Debajo, «Plazo de fiado: N días · Cambiar» (`PUT /receivables/settings`). Irá a Ajustes cuando exista.
- Cuatro cifras de `GET /receivables/summary`:
  - Por cobrar, azul, con «n clientes te deben»;
  - Vencido, rojo, con «n clientes»;
  - Cobrado este mes, verde, con «n abonos»;
  - Saldo a favor, violeta, con «n clientes».
- Chips Todos, Vencidos · n, Vencen pronto, Al día y Saldo a favor, y el buscador por nombre o teléfono. El filtro queda en el enlace (`?filtro=vencidos`).
- «Clientes que te deben», vencidos primero, 25 por página con «Ver más clientes». Cada fila lleva:
  - iniciales con el color del estado, nombre y «Supera cupo» si aplica;
  - la antigüedad («2 deudas · la más antigua venció el dd/mm/aaaa»), el saldo y el estado (Vencido · n días, Vence en n días, Vence hoy, Al día);
  - «Abono» y WhatsApp.
- La cuenta del cliente va a la derecha (panel lateral) o, en móvil, en una hoja inferior. Su enlace es `?cliente=<id>`.
- **Fila en una lista angosta (F2-4c):** la fila cambia por el ancho de la lista (consulta de contenedor `@2xl`), no de la ventana. Con menos de 42 rem (por ejemplo, a 1024–1279 px con el panel abierto) pasa a dos líneas: iniciales y nombre arriba (nombre en dos líneas como máximo, con «…»), y debajo, a la derecha, «monto + estado» y «Abono + WhatsApp», que bajan por grupos.
- **Clientes sin deuda (F2-4c):** si la búsqueda no encuentra a nadie con saldo (filtro «Todos»), debajo aparece «Otros clientes» con los clientes activos que coinciden, en $ 0. Sin ninguno, «Crear cliente» (nombre y teléfono; el nombre parte de la búsqueda, o el teléfono si se buscó un número). Con otro filtro, «Buscar en todos».

**Cuenta del cliente:**
- Estado («Vencido hace n días», «Vence en n días», «Al día»), «Te debe» en grande y el cupo con su barra («84 % usado», en rojo si lo supera) y «Editar cupo».
- Acciones: «Registrar abono», «Recordar por WhatsApp», «Cruzar saldo a favor» (si tiene saldo y deuda) y «Deuda inicial».
- Deudas abiertas: «Ver venta», o «Cambiar vencimiento» y «Anular» en una deuda inicial.
- Extracto, del más reciente al más antiguo: lo que suma en rojo con «+», lo que resta en verde con «−», cada fila con su saldo, y al final «Saldo».
- Abonos, con «Anular».

**WhatsApp:** abre `wa.me` con un mensaje escrito para que el dueño lo envíe; nada se envía solo.
- El recordatorio lleva el saldo y la fecha más próxima, o la más antigua si algo está vencido.
- Tras un abono aparece «Enviar comprobante por WhatsApp», con el monto y el nuevo saldo.
- Solo con un celular colombiano válido: si no, el botón no aparece.

**Ocultos hasta su fase:** «Debo» (F2c), «Próximo recordatorio» y los recordatorios automáticos (F3), y la minigráfica y la variación % de las cifras.

**Pruebas:** `scripts/verify-cartera-ui.mjs` (en `npm test`) y `npm.cmd run test:cartera-browser` (`CARTERA_SCREENSHOTS=<carpeta>` guarda capturas a 1440, 1164 y 375 px). Desde F2-4c la prueba mide que nombre, monto y estado no se solapen a 1024, 1164, 1280 y 1440 px, con y sin panel, y a 375 px. También que las cuatro cifras no se partan con montos de 7 y 9 cifras a 1024, 1164, 1280 y 1440 px.

**Cifras sin partirse (F2-4c):** el monto nunca pasa a dos líneas. Se muestra completo si cabe; si no, completo un tamaño menor; y si tampoco cabe, en la forma corta de Inicio («$ 1,9 M», `formatCopCompact`), con el monto completo para lectores de pantalla y en la información sobre herramientas (`components/cartera/FitAmount.tsx`).

## R5 · Inventario v2 (`/dashboard/inventario`, I-3)

Referencia visual: [`inventario.png`](inventario.png). Contrato: [sección 9.3](../inventory-v2-contract.md#93-i-3-implementada-pantalla-de-inventario). Código: `components/inventory-v2/` y `lib/inventory-v2-ui.mjs`.

**Página** (tema `.vy-theme`):
- Cabecera con icono azul, «Inventario · Tus productos, precios y existencias», «Importar / Exportar» (→ `/dashboard/inventario/lotes`) y «Agregar producto».
- Tres cifras de `GET /inventory/summary`: Productos (azul, «n variantes»), Valor a costo (verde, «Precio de venta: $X»; el monto nunca se parte, `FitAmount`) y Stock bajo (naranja, «n agotados»). Averiados, oculta hasta I-4. Si la ruta falla, la sección se oculta.
- Búsqueda: «Busca por modelo («13 pro»), nombre, diseño o código», con «Escanear» (pone el foco; el lector escribe y pulsa Enter). Selector de categoría y botón «Categorías».
- Chips: Todos, Stock bajo · n, Agotados · n, Sin precio, Usados. Averiados desde I-4; Celulares y Accesorios desde I-5b (ver abajo); Servicios, oculto hasta I-7.
- Lista agrupada por referencia: casilla (para agrupar), foto, nombre, tipo, categoría · marca, variantes en chips «diseño · precio · stock» (borde naranja si está baja, rojo si está agotada; hasta 6 y «+n»), rango de precio y margen en verde, unidades con barra frente al mínimo, estado. Con la lista a 48 rem o más, cuatro columnas; más angosta (ficha abierta), dos líneas.
- Con productos marcados, una barra flotante «n productos seleccionados · Agrupar en una referencia».

**Ficha** (a la derecha; hoja inferior en móvil): foto, nombre, tipo y categoría, garantía de la variante; pestañas Variantes, Existencias, Ficha y Movimientos (flechas, Inicio y Fin). El botón «Publicar en la tienda» del pie está oculto desde C-1.

**Móvil (375 px):** tarjetas por referencia; − / + en los productos de una variante, con confirmación «n → n±1» y motivo «Conteo rápido».

**`/dashboard/inventario/hoja`:** aviso «La hoja de cálculo ya no se edita aquí» con enlace a Importar / Exportar.

**Pruebas:** `scripts/verify-inventory-v2-ui.mjs` (en `npm test`) y `npm.cmd run test:inventory-browser` (`INVENTORY_SCREENSHOTS=<carpeta>` guarda capturas a 1440 y 375 px).

### R5 · Celulares por IMEI (I-5b)

Contrato: [sección 9.6](../inventory-v2-contract.md#96-i-5b-implementada-celulares-por-imei-interfaz). Código: `components/inventory-v2/units.tsx`, `components/sell/UnitPicker.tsx` y `lib/inventory-units-ui.mjs`.

- **Chips:** «Celulares» (`kind=UNIT`) y «Accesorios» (`kind=QUANTITY`) después de «Todos», como en la maqueta. «Servicios» (`kind=SERVICE`) aparece desde I-7.
- **Fila de un producto por unidad:** pastilla «Por unidad · IMEI»; las variantes en chips «diseño · condición · precio · stock» (la condición con fondo naranja si no es nueva); «n equipos» en lugar de «n disp.» y debajo «n IMEI registrados · n apartados». Sin − / + en móvil.
- **Agregar producto:** dos opciones, «Por cantidad» y «Por unidad (IMEI)»; con la segunda, la nota dice la garantía según la condición («180 días (nuevo)» o «30 días (usado o reacondicionado)»).
- **Ficha de un producto por unidad:** la pestaña «Existencias» se llama «Equipos». Muestra cuatro cifras (Disponibles, Apartados, Averiados, En proveedor), el botón principal «Registrar equipos», las seis acciones de averiados, el filtro por estado y la lista de equipos (IMEI en monoespaciada, IMEI 2, serial, condición, costo y estado: Disponible, Apartado, Vendido, Averiado, En proveedor, Dado de baja), cada uno con «Historial» y, si está en una venta, «Ver la venta».
- **Registrar equipos:** un campo de escaneo con el foco fijo; cada Enter del lector agrega una fila numerada con su IMEI (editable) y, desplegable, IMEI 2, serial y costo. Las filas con error se ven en rojo con el motivo (IMEI repetido en la lista, formato, serial con espacios); el aviso de Luhn va en naranja y no bloquea. Si el IMEI ya existe, el mensaje dice en qué producto.
- **Averiados por equipo:** el diálogo lista los equipos en el estado que la acción toma, con casillas. «Vuelve del proveedor» pregunta «Reparado» o «Reposición»; la reposición pide el IMEI nuevo con el mismo campo de escaneo. La baja muestra la pérdida antes de confirmar.
- **Convertir a por unidad:** en la pestaña Ficha de un producto por cantidad; explica los requisitos, pide un campo de escaneo por variante con «n de N IMEI» y explica cada rechazo (averiados, ventas por entregar con su enlace, IMEI faltantes o tomados).
- **Buscar por IMEI:** el mismo buscador; un IMEI exacto abre la ficha en «Equipos» con el historial de ese equipo (`?producto=…&variante=…&equipo=…`).
- **Vender:** el buscador acepta un IMEI (Enter): agrega ese equipo al ticket. Bajo cada línea de celular, chips azules «IMEI · condición» (con × para cambiarlo) o «Falta elegir n equipos». Al cobrar o confirmar, la hoja «Elige los equipos» lista los disponibles por línea con IMEI y condición, con su propio campo de escaneo, y exige tantos como la cantidad. Si otro vendedor tomó uno, la hoja se abre de nuevo con el aviso en rojo.
- **Pedidos:** convertir un pedido con un celular abre la misma hoja.
- **Detalle de la venta:** chips «IMEI …» bajo cada línea (grises y con «devuelto revendible», «devuelto dañado» o «venta cancelada» si ya salió). La devolución de una línea con equipos es equipo por equipo («No vuelve», «Revendible», «Dañado»); la de una línea vendida antes de registrar equipos pide el IMEI de cada equipo devuelto en un recuadro naranja.

**Pruebas:** `scripts/verify-inventory-units-ui.mjs` (en `npm test`) y `npm.cmd run test:units-browser` (`UNITS_SCREENSHOTS=<carpeta>` guarda capturas a 1440 y 375 px).

## Garantías y reclamos (I-6)

Contrato: [sección 9.7](../inventory-v2-contract.md#97-i-6-implementada-garantías-vendidas-y-reclamos). Código: `components/history/WarrantyClaims.tsx` y `lib/warranty-ui.mjs`.

- **Detalle de la venta:** bajo cada línea por cantidad, en verde «En garantía hasta dd/mm/aaaa», en rojo «Garantía vencida (dd/mm/aaaa)» o en gris «Sin garantía»; en un celular, el texto va en el chip de cada IMEI («cambiado por garantía» cuando salió por un cambio).
- **«Garantía y reclamos»:** encabezado en mayúsculas pequeñas con el botón «Reclamo de garantía». El formulario elige el producto (cada opción dice su garantía y si ya tiene un reclamo abierto), muestra la garantía en una pastilla y el motivo del cliente. Fuera de plazo aparece un recuadro naranja: «Fuera de plazo: …», la casilla «Abrir el reclamo de todas formas» y el motivo obligatorio.
- **Cada reclamo:** tarjeta con el producto (y el IMEI), el estado en pastilla (Abierto naranja, Cambiado verde, Rechazado rojo, Cerrado gris), el motivo del cliente, el historial con línea azul a la izquierda y sus acciones: «Cambiar por otro igual» (azul; en un celular abre la hoja «Elige los equipos»), «Rechazar» (texto rojo, pide el motivo) y, resuelto, «Cerrar reclamo». Tras un cambio de celular: «El equipo nuevo conserva el fin de garantía original».
- **Historial:** «Con reclamo abierto» al final del selector de estado.
- **Inventario:** al buscar el IMEI de un equipo vendido, una tarjeta bajo el aviso: «IMEI · Vendido · En garantía hasta …» y «Ver la venta».

**Pruebas:** `scripts/verify-warranty-ui.mjs` (en `npm test`) y `npm.cmd run test:warranty-browser` (`WARRANTY_SCREENSHOTS=<carpeta>` guarda capturas a 1440 y 375 px).

## Vender con variantes, categorías, escáner y servicios (I-7)

Contrato: [sección 9.8](../inventory-v2-contract.md#98-i-7-implementada-vender-con-variantes-categorías-escáner-y-servicios). Referencia visual: [`vender-escritorio.png`](vender-escritorio.png) e [`inventario.png`](inventario.png). Código: `components/sell/ProductGrid.tsx`, `components/sell/SellPanel.tsx`, `components/sell/useSellDraft.ts` y `lib/sell-catalog.mjs`; en Inventario, `components/inventory-v2/dialogs.tsx`, `InventoryPage.tsx` y `ProductPanel.tsx`.

| Bloque | Qué muestra | Depende de |
| --- | --- | --- |
| Buscador | «Buscar por modelo, nombre, diseño, código o IMEI», con el icono del lector y el atajo F1. Al escribir, la rejilla muestra los grupos de la búsqueda («13pro» encuentra «13 Pro»). **Enter** con un código exacto (código de barras, SKU o IMEI) lo agrega al ticket sin más clics y vacía el buscador; un IMEI agrega ese equipo; si nada coincide: «Ningún producto coincide con ese código.» | `GET /inventory/search?q=&limit=24` |
| Chips de categoría | «Todos» y las categorías del dueño, en su orden, con desplazamiento horizontal en móvil (`aria-pressed`). Ocultos si el dueño no tiene categorías | `GET /inventory/categories`; la rejilla, `GET /inventory/products?categoryId=` |
| Tarjeta de una referencia con una variante | Igual que antes (foto, nombre, SKU, precio, un dato de disponibilidad, + y − n +) | `GET /inventory/products` |
| Tarjeta de una referencia con varias variantes | Foto, nombre, «n diseños · n disponibles» («versiones» en celulares), **rango de precio** («$ 25.000 – 35.000») y «Elegir diseño». Al abrirla ocupa toda la fila y muestra las fichas «diseño · $ precio · disponibles» (naranja con stock bajo, rojo y desactivada si está agotada; un celular usado dice «Usado»). Un toque agrega esa variante; la ficha elegida se ve azul con su cantidad. El nombre accesible de cada ficha incluye el precio y las existencias | Igual |
| Servicio en la rejilla | «Precio de lista · editable» bajo el nombre y la pastilla morada «Servicio» con una llave inglesa; nunca «Agotado» ni «Quedan n» | Igual |
| Servicio en el ticket | «Precio cobrado (c/u)» editable (campo de monto) y debajo «Precio de lista $ X»; − n + sin tope. Un precio fuera de 0 a $ 1.000.000.000.000 o con decimales muestra el error en rojo y no se envía. El total sigue siendo el del servidor | `PATCH /sales/:id` con `lines[].unitPrice` |
| Inventario | «Agregar producto» ofrece tres opciones: «Por cantidad», «Por unidad (IMEI)» y **«Servicio»** («Reparaciones o instalaciones: sin existencias»), con la nota «Un servicio no lleva existencias ni se agota…». Chip «Servicios»; en la lista, «Sin existencias» y la pastilla «Servicio»; en la ficha, la pestaña Existencias explica que no lleva existencias y no tiene movimientos ni ± rápidos | `POST /inventory/products` con `kind: SERVICE` |

**Compatibilidad:** con una API sin `GET /inventory/products` (404), Vender vuelve a `GET /inventory/items`, con una tarjeta por artículo como antes, y el lector solo reconoce IMEI. Si la búsqueda encuentra un IMEI cuya variante no viene en los grupos, se usa la búsqueda de equipos de I-5b.

**Diferencias con la maqueta:**
- Los chips de categoría son las **categorías del dueño**, sin icono; la maqueta muestra «Celulares», «Accesorios» y «Repuestos» con iconos.
- El buscador va bajo la cabecera, a todo el ancho de la columna de productos, y no junto al título.
- Las fichas de variante y el precio editable del servicio no están en la maqueta: siguen su estilo (bordes redondeados, azul de selección, tonos de disponibilidad).
- Sigue sin la pastilla «Stock: n»: un solo dato de disponibilidad.

**Pruebas:** `scripts/verify-sell-catalog.mjs` (en `npm test`) y `npm.cmd run test:sell-v2-browser` (`SELL_V2_SCREENSHOTS=<carpeta>` guarda capturas a 1440 y 375 px: `1440-variantes`, `1440-ticket-mixto`, `1440-venta-mixta`, `375-variantes`, `375-ticket-mixto`). `test:inventory-browser` cubre el alta de un servicio y el chip «Servicios».

## Precio rebajado con motivo (V-1)

Contrato: [sección 15 del contrato de ventas](../sales-contract.md#15-precio-rebajado-con-motivo-v-1). Código: `components/sell/PriceCut.tsx`, `components/sell/SellPanel.tsx`, `components/sell/useSellDraft.ts` y `lib/price-cut-ui.mjs`; en Historial, `components/history/HistoryPanel.tsx` y `SaleDetailPanel.tsx`.

| Bloque | Qué muestra | Depende de |
| --- | --- | --- |
| Precio de la línea (producto) | «$ 65.000 c/u» como botón azul subrayado con un lápiz; con rebaja, el precio final. Su nombre accesible dice el producto y el precio. Los servicios siguen con «Precio cobrado (c/u)» (I-7) | — |
| Editor «Precio final (c/u)» | Se abre bajo el precio, dentro de la línea: campo de monto con el precio actual, «Precio de lista $ X», la vista previa «$ 65.000 → $ 60.000 · rebaja $ 5.000» y, si hay rebaja, «Motivo de la rebaja (obligatorio)» con cuatro chips (`aria-pressed`): «Negociación con el cliente», «Cliente frecuente», «Producto con detalle» y «Otro», que abre un texto de hasta 200 caracteres con contador. Botones «Aplicar», «Quitar rebaja» (si la hay) y «Cancelar». Los errores van en rojo en el editor: «Elige el motivo de la rebaja.», «Escribe el motivo de la rebaja (de 3 a 200 caracteres).» y «El precio final no puede ser mayor que el de lista ($ X).» | Nada se envía hasta «Aplicar»; después, `PATCH /sales/:id` con `finalUnitPrice`, `discountReason` y `discountReasonCode` |
| Línea con rebaja | Bajo el precio, «$ 65.000 → $ 60.000 · rebaja $ 5.000» y «Motivo: …». Un borrador anterior a V-1 con descuento y sin motivo dice en rojo «Sin motivo: toca el precio para indicarlo.» | La línea guardada |
| Aviso de costo | Naranja (`#B93815`) con triángulo: «Por debajo del costo ($ 50.000)». En el editor, mientras se escribe (con el costo de referencia que devolvió el servidor para esa línea); en la línea, con el aviso `BELOW_COST` de la respuesta. No bloquea el cobro | `warnings` de `PATCH`/`GET /sales/:id` |
| Totales | Como antes, del servidor; la nota bajo el total dice «Subtotal $ X · Rebajas $ Y» | `PATCH /sales/:id` |
| Historial | La pastilla ámbar «Con rebaja» junto al estado de la venta | `GET /sales` (líneas) |
| Detalle de la venta | En cada línea rebajada: «1 × $ precio final · SKU», «$ 65.000 → $ 60.000 · rebaja $ 5.000» y «Motivo: …» («Sin motivo registrado» en las anteriores a V-1) | `GET /sales/:id` |

**Móvil (375 px):** el editor va dentro de la hoja del ticket, en la columna de la línea; los chips se reparten en varias filas. Sin desplazamiento horizontal.

**Diferencias con la maqueta:** la maqueta no tiene rebajas; el editor sigue su estilo (bordes redondeados, azul de selección y el naranja de los avisos).

**Pruebas:** `scripts/verify-price-cut-ui.mjs` (en `npm test`) y `npm.cmd run test:price-cut-browser` (`PRICE_CUT_SCREENSHOTS=<carpeta>` guarda capturas a 1440 y 375 px: `1440-editor-rebaja`, `1440-ticket-rebaja`, `1440-historial-rebaja`, `375-editor-rebaja` y `375-ticket-rebaja`).
