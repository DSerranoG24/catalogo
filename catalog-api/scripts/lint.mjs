// npm run lint (docs/testing.md). ESLint is the one of the panel: see eslint.config.mjs.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), eslint = path.join(api, "../catalog-generator/node_modules/eslint/bin/eslint.js");
if (!existsSync(eslint)) { console.error("El lint de la API usa el ESLint del panel. Instálalo antes: npm ci en catalog-generator."); process.exit(1); }
process.exitCode = spawnSync(process.execPath, [eslint, ".", ...process.argv.slice(2)], { cwd: api, stdio: "inherit" }).status ?? 1;
