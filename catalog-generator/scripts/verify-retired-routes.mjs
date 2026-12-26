import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// C-8 (docs/catalog-contract.md): the catalog of before was retired. Its panel routes go to Catálogo, and nothing of the
// panel or the store calls its API (catalog products and categories, reviews, «Publicar en catálogo», catalog featured products).
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const previous = Module._extensions[".ts"];
Module._extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);

try {
  const config = require("../next.config.ts").default;
  const redirects = await config.redirects();
  // The same matching as Next for «:path*»: zero or more segments.
  const destination = pathname => redirects.find(rule => new RegExp(`^${rule.source.replace("/:path*", "(?:/.*)?")}$`).test(pathname))?.destination;
  for (const old of ["/dashboard/catalogos", "/dashboard/catalogos/nuevo", "/dashboard/catalogos/11111111-1111-4111-8111-111111111111",
    "/dashboard/catalogos/11111111-1111-4111-8111-111111111111/productos"]) assert.equal(destination(old), "/dashboard/catalogo", old);
  for (const current of ["/dashboard/catalogo", "/dashboard/inventario", "/dashboard/catalogos-extra"]) assert.equal(destination(current), undefined, current);
  assert.equal(fs.existsSync(path.join(root, "app/dashboard/catalogos")), false, "the old screens of the catalogs are gone");
  // I-11: the sheet of inventory is gone and the address of its batches goes to «Importar / Exportar».
  assert.equal(destination("/dashboard/inventario/lotes"), "/dashboard/inventario/importar");
  for (const gone of ["app/dashboard/inventario/hoja", "app/dashboard/inventario/lotes", "components/inventory/InventorySheet.tsx", "lib/inventory-sheet"]) assert.equal(fs.existsSync(path.join(root, gone)), false, gone);
  console.log("PASS the old panel routes of the catalogs go to Catálogo; the current ones are not touched");

  const files = [];
  const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else if (/\.(ts|tsx|mjs)$/.test(entry.name)) files.push(full); } };
  for (const dir of ["app", "components", "lib"]) walk(path.join(root, dir));
  const retired = [/["'`]\/products(?:[/"'`?]|$)/, /["'`]\/categories(?:[/"'`?]|$)/, /["'`]\/reviews(?:[/"'`?]|$)/, /["'`]\/product-images(?:[/"'`?]|$)/,
    /\/inventory\/publications/, /\/catalogs\/[^"'`]*\/featured/, /\/products\/[^"'`]*\/reviews/,
    // I-11: the «Hoja de inventario» and what only it called.
    /\/inventory\/(?:workbook|batches|export)(?:[/"'`?]|$)/, /\/dashboard\/inventario\/(?:hoja|lotes)/,
    // T-3: the API of compatibilities before I-10. Of it only one model is read, GET /device-models/:id.
    /["'`]\/device-brands/, /["'`]\/device-models(?!\/\$\{)/, /\/inventory\/items\/[^"'`]*\/compatib/];
  // The public detail of the store (/public/catalogs/:id/products/:id, lib/public-catalog.server.ts) is current: its reads are skipped.
  const offenders = files.flatMap(file => { const text = fs.readFileSync(file, "utf8").split("\n").filter(line => !line.includes("readPublic<")).join("\n"); return retired.filter(pattern => pattern.test(text)).map(pattern => `${path.relative(root, file)} ${pattern}`); });
  assert.deepEqual(offenders, [], "a live file calls a retired route of the API");
  // C-8b: of /catalogs the panel only lists, changes the design, previews and deletes for good, and the banners. Creating, reading one,
  // the logo, archiving, reactivating, counting orders and DELETE /catalogs/:id were retired.
  const current = [/^\/catalogs$/, /^\/catalogs\/\$\{[^}]+\}$/, /^\/catalogs\/\$\{[^}]+\}\/(?:deletion-preview|delete-permanently)$/, /^\/catalogs\/\$\{[^}]+\}\/banners(?:\/|\$|$)/];
  const calls = files.flatMap(file => { const text = fs.readFileSync(file, "utf8");
    return [...text.matchAll(/["'`](\/catalogs[^"'`?]*)/g)].map(match => ({ file: path.relative(root, file), path: match[1], line: text.slice(0, match.index).split("\n").length })); });
  const unknown = calls.filter(call => !current.some(pattern => pattern.test(call.path))).map(call => `${call.file}:${call.line} ${call.path}`);
  assert.deepEqual(unknown, [], "a live file calls a retired route of the catalogs");
  // The only use of /catalogs/:id is the change of design (PUT), never a read nor a DELETE.
  const single = calls.filter(call => /^\/catalogs\/\$\{[^}]+\}$/.test(call.path));
  for (const call of single) assert.match(fs.readFileSync(path.join(root, call.file), "utf8").split("\n")[call.line - 1], /method:\s*"PUT"/, `${call.file}:${call.line}`);
  assert.ok(calls.length >= 4 && single.length >= 1, "the current calls are found");
  console.log(`PASS no file of the panel or the store (${files.length}) calls a retired route of the API; ${calls.length} calls to /catalogs, all current`);

  // /admin: since C-8 the API counts the stores that show a reference and sends visibleReferences; an older API does not send it.
  const { parseAdminMetrics } = require("../lib/admin-metrics.ts");
  const cohort = { initiated: 0, pending: 0, confirmedCurrent: 0, confirmedKnown: 0, confirmedDated: 0, legacyCancelledUnknown: 0, confirmedCurrentPercent: null, confirmedKnownPercent: null };
  const metrics = catalogs => ({ asOf: "2026-12-09T12:00:00.000Z", timeZone: "America/Bogota", includesAdmin: true, visits: { last7Days: null, last30Days: null },
    accounts: { total: 2, last7Days: 0, last30Days: 0, active: 1, activePercent: 50, unverified: 0, unverifiedPercent: 0 }, catalogs,
    orders: { total: 0, last7Days: 0, last30Days: 0 }, repeat: { withOrders: 0, repeating: 0, percent: null }, funnel: { allTime: cohort, last7Days: cohort, last30Days: cohort },
    daily: Array.from({ length: 30 }, (_, index) => ({ date: `2026-11-${String(index + 1).padStart(2, "0")}`, accountsCreated: 0, ordersCreated: 0 })) });
  assert.equal(parseAdminMetrics(metrics({ published: 1, last7Days: 0, last30Days: 1, visibleReferences: 7 })).catalogs.visibleReferences, 7);
  assert.equal(parseAdminMetrics(metrics({ published: 1, last7Days: 0, last30Days: 1 })).catalogs.visibleReferences, null);
  assert.throws(() => parseAdminMetrics(metrics({ published: 1, last7Days: 0, last30Days: 1, visibleReferences: -1 })));
  console.log("PASS /admin reads the visible references of the new API and works with an API older than C-8");
} finally { if (previous) Module._extensions[".ts"] = previous; else delete Module._extensions[".ts"]; }
