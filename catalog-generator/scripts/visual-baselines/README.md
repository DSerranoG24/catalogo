# Referencias visuales del catálogo público

Estilos calculados de las tarjetas y los temas de la tienda, grabados con `verify-ui-pilot.mjs` **antes** de C-1.

- Código: `main` en `506dfdd` (07/12/2026), sin cambios de C-1. Los datos son sintéticos.
- Navegador: el que eligió la prueba en Windows (Chrome y Edge 158). Otra versión del navegador puede dar diferencias que no son del código: en ese caso, graba primero la referencia con el código anterior.
- Se guardan comprimidas. Para comparar, descomprímelas fuera del repositorio (Git Bash):

```bash
gzip -dc scripts/visual-baselines/public-cards.json.gz > "$TEMP/public-cards.json"
gzip -dc scripts/visual-baselines/public-themes.json.gz > "$TEMP/public-themes.json"
node scripts/verify-ui-pilot.mjs --https-api --public-cards --card-baseline "$TEMP/public-cards.json"
node scripts/verify-ui-pilot.mjs --https-api --public-themes --theme-baseline "$TEMP/public-themes.json"
```

El build previo es el de «Interfaz común y apariencia» de [docs/testing.md](../../../docs/testing.md#pruebas-de-navegador).
