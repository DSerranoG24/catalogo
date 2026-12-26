# Referencias visuales del catálogo público

Estilos calculados de las tarjetas y los temas de la tienda, grabados con `verify-ui-pilot.mjs` **antes** de C-1.

- Código: `main` en `506dfdd` (07/12/2026), sin cambios de C-1. Los datos son sintéticos.
- Navegador: el que eligió la prueba en Windows (Chrome y Edge 158). Otra versión del navegador puede dar diferencias que no son del código: en ese caso, graba primero la referencia con el código anterior.
- `public-themes.json.gz`: T-3 (24/12/2026) grabó de nuevo **solo las 28 fichas de producto**, porque la ficha cambió en C-8 (sin reseñas) y C-9 (variantes). El catálogo y los carritos conservan la referencia de C-1, y T-3 comprobó que siguen idénticos.
- `product-variants.json.gz` (C-9) es aparte: la ficha de un producto con 8 variantes, grabada con `main` en `7e3b13f` (14/12/2026), antes de C-9. Guarda huellas de los estilos y de los píxeles, así que depende del navegador y de las fuentes del equipo. Se pasa sin descomprimir: `node scripts/verify-ui-pilot.mjs --https-api --public-variants --variant-baseline scripts/visual-baselines/product-variants.json.gz`.
- Las otras dos se guardan comprimidas. Para comparar, descomprímelas fuera del repositorio (Git Bash):

```bash
gzip -dc scripts/visual-baselines/public-cards.json.gz > "$TEMP/public-cards.json"
gzip -dc scripts/visual-baselines/public-themes.json.gz > "$TEMP/public-themes.json"
node scripts/verify-ui-pilot.mjs --https-api --public-cards --card-baseline "$TEMP/public-cards.json"
node scripts/verify-ui-pilot.mjs --https-api --public-themes --theme-baseline "$TEMP/public-themes.json"
```

El build previo es el de «Interfaz común y apariencia» de [docs/testing.md](../../../docs/testing.md#pruebas-de-navegador).
