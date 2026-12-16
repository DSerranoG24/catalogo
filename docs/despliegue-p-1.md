# Despliegue de P-1: fotos ligeras

P-1 reduce lo que Supabase envía por las fotos. El diseño está en [fotos de productos](product-photos.md).

| Rama | Migración | Estado |
| --- | --- | --- |
| `p-1` sobre `main` (`bc999bd`) | Ninguna | Sin publicar |

> **P-2 sustituye este runbook.** La rama `p-2` incluye P-1 y se publica con [su propio runbook](despliegue-p-2.md). Las fotos anteriores las reduce el script de P-2 al copiarlas a R2; el script de P-1 (`recompress-photos`) ya no existe. Lo que sigue solo aplica si publicas `p-1` sin `p-2`.

El código funciona sin reducir las fotos antiguas: mientras una no tenga miniatura, las listas muestran la foto completa, como hoy, pero el navegador ya no la descarga otra vez el mismo día.

Este documento no autoriza a ningún agente a ejecutarlo: lo ejecuta el dueño.

## 1. Publicar el código

Sin migración, sin variables nuevas en Render ni en Vercel y sin cambios en Supabase. Render y Vercel no terminan a la vez, y las dos combinaciones funcionan:

| Combinación | Qué pasa |
| --- | --- |
| API nueva, panel anterior | Las listas ya usan miniaturas cuando existen. Una foto de más de 1,5 MB se rechaza con «La foto pesa más de 1,5 MB. Recarga la página…». |
| Panel nuevo, API anterior | El panel envía la foto ya reducida. La API anterior rechaza el archivo adicional y el panel repite el envío sin la miniatura. |

Comprobación: sube una foto de celular a un producto. Se debe ver derecha y, en Supabase → Storage, quedar en menos de 300 KB, con otro archivo terminado en `.thumb.webp` al lado.

## Volver atrás

- **El código:** se puede volver a `bc999bd`. Las fotos reducidas se siguen viendo. Las miniaturas quedan sin uso y la API anterior las listaría como archivos de ruta desconocida, que nunca borra.
