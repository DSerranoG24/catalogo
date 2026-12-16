# Despliegue de F4-2

F4-2 añade la API de Servicio técnico. No tiene pantallas: el dueño no ve ningún cambio en el panel hasta F4-4. Rutas y reglas: [contrato, sección 17](service-contract.md#17-api-de-f4-2-sin-migración).

| Rama | Migración | Estado |
| --- | --- | --- |
| `f4-2` sobre `main` (`9a7f69c`) | Ninguna. Usa la de F4-1, ya aplicada | Merge y push autorizados por el dueño (16/12/2026) |

## Antes de publicar

1. **`SERVICE_SECRET_KEYS` en Render (solo la API).** La crea el dueño como explica el [runbook de F4-1, sección 8](despliegue-f4-1.md#8-service_secret_keys-solo-desde-f4-2). Guarda una copia en tu gestor de contraseñas. Se puede crear antes o después de publicar; sin ella solo queda desactivada la contraseña del equipo.
2. **R2 (P-2).** Las fotos de las órdenes usan siempre el bucket privado. Si sus variables faltan, subir una foto responde «No se pudo subir la foto» y lo demás funciona.

## Riesgos del despliegue simultáneo

| Combinación | Qué pasa |
| --- | --- |
| API nueva + panel anterior | Funciona. El panel no llama a las rutas nuevas. |
| API anterior + panel nuevo | Funciona. El panel no cambia en F4-2. |
| API nueva sin `SERVICE_SECRET_KEYS` | Las órdenes funcionan. Guardar o ver una contraseña responde 503 con un mensaje claro, y nunca se guarda sin cifrar. |

**Volver atrás.** Publicar de nuevo `9a7f69c` es seguro: las órdenes creadas se quedan en la base y esa versión ya las limpia al cerrar la cuenta y al anonimizar un cliente. No vuelvas a una versión anterior a F4-1 si ya hay órdenes: no limpiaría sus datos personales.

## Después de publicar

El dueño comprueba que Render y Vercel están en verde y que el panel funciona igual que antes. Las rutas se prueban desde el panel en F4-4.
