import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import ts from "typescript";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): «Importar / Exportar Excel» in a real browser through the Next proxy, at 1440 and
// 375 px. The API is simulated on loopback, but the files, the plan of each row and the summary are the ones of the real API.
// Screenshots: IMPORT_SCREENSHOTS=<folder outside the repo>.
const require = createRequire(import.meta.url), previous = Module._extensions[".ts"];
Module._extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
require("../../catalog-api/src/testing/local-database-guard.ts").blockEnvFiles(); // Prisma Client, loaded by a module of the API, looks for its .env.
const { planImport, importSummary } = require("../../catalog-api/src/services/inventory-import-plan.ts"), { writeXlsx } = require("../../catalog-api/src/services/xlsx-writer.ts");
const { templateXlsx, exportXlsx, pendingXlsx, previousSheetXlsx, IMPORT_COLUMNS, EXAMPLE_ROWS } = require("../../catalog-api/src/services/inventory-import-sheet.ts");
if (previous) Module._extensions[".ts"] = previous; else delete Module._extensions[".ts"];

const checks = [], unknown = [], folder = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-import-files-"));
const PART = 200, product = { id: "p1", name: "Forro silicona", kind: "QUANTITY", internalUse: false, archived: false, category: "Forros", brand: null, description: null };
const item = { id: "i1", productId: "p1", name: "Forro silicona · Samsung A36", sku: "FOR-A36", barcode: null, attributes: [{ name: "Modelo", value: "Samsung A36" }], condition: "NEW", warrantyDays: 0, minimumStock: 2, stock: 7, dataVersion: 1, price: "25000", cost: "9000", termsVersion: 1, offerPrice: "22000", models: [] };
let state, current, applied, calls, dropNext, staleNext, downloads;
const reset = () => { state = { products: [product], items: [item], categories: [{ id: "c1", name: "Forros" }], models: [], brands: [], retired: new Set(), recentEntries: new Set() }; current = null; applied = new Map(); calls = []; dropNext = 0; staleNext = false; downloads = []; };
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const needs = () => current.plan.some(row => row.repeat);
function view() {
  if (!current) return null;
  const { importId, plan, summary } = current, work = plan.filter(row => row.actions.length), partOf = new Map(work.map((row, index) => [row.row, Math.floor(index / PART) + 1]));
  const parts = summary.withErrors ? [] : Array.from({ length: Math.ceil(work.length / PART) }, (_, n) => ({ part: n + 1, rows: work.slice(n * PART, (n + 1) * PART).length, planHash: hash([importId, n, current.revision]), status: applied.has(n + 1) ? "APPLIED" : "PENDING", counts: applied.get(n + 1) ?? null }));
  return { importId: parts.length ? importId : null, status: summary.withErrors ? "ERRORS" : !work.length ? "NOTHING" : applied.size === parts.length ? "APPLIED" : applied.size ? "PARTIAL" : "READY", parts, summary, updateDetails: current.updateDetails, repeatedFile: null, needsRepeatConfirmation: needs(),
    rows: plan.map(({ write, models, ...row }) => ({ ...row, part: partOf.get(row.row) ?? null, done: applied.has(partOf.get(row.row)), isNew: Boolean(write?.variant), models: models.map(model => ({ label: model.label, isNew: "brandName" in model.input })) })) };
}
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339"), p = url.pathname.replace("/api", ""), chunks = []; for await (const chunk of req) chunks.push(chunk);
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  const fail = (status, code) => reply({ error: code, message: code }, status);
  const xlsx = (bytes, name) => { downloads.push(name); res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${name}"` }); res.end(Buffer.from(bytes)); };
  if (p === "/me") return reply({ user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: new Date().toISOString(), hasLocalPassword: true } });
  if (p === "/expenses/scheduled/sync") return reply({ success: true });
  if (req.method === "GET") {
    if (p === "/inventory/imports") return reply({ result: { current: current && applied.size < view().parts.length ? view() : null, previousSheet: true, export: { products: 1, variants: 1, files: 1 } } });
    if (p === "/inventory/imports/template") return xlsx(templateXlsx(), "plantilla-inventario.xlsx");
    if (p === "/inventory/imports/export") return xlsx(exportXlsx([{ ...product, items: [{ ...item, models: [] }] }]), "mi-inventario.xlsx");
    if (p === "/inventory/imports/previous-sheet") return xlsx(previousSheetXlsx(JSON.stringify({ sheetOrder: ["a"], sheets: { a: { name: "Hoja 1", cellData: { 0: { 0: { v: "SKU" } } } } } })), "hoja-anterior.xlsx");
    if (p.endsWith("/pending")) return xlsx(pendingXlsx([{ row: 2, values: { product: "Forro" } }]), "filas-por-importar.xlsx");
    if (p === "/inventory/categories") return reply({ result: { categories: [] } });
    if (p === "/inventory/products") return reply({ result: { products: [], page: 1, hasMore: false } });
    if (p === "/inventory/summary") return fail(404, "NOT_FOUND");
    unknown.push(p); return reply({}, 404);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  if (p === "/inventory/imports/preview") { const plan = planImport(body.rows, state, randomUUID, body.updateDetails); applied = new Map(); current = { updateDetails: body.updateDetails, importId: body.importId, plan, revision: 0, summary: importSummary(plan, state.categories.map(row => row.name)) }; const result = view(); if (!result.importId) current = null; return reply({ result }); }
  if (p.endsWith("/review")) { current.revision++; return reply({ result: view() }); }
  if (p.endsWith("/discard")) { current = null; return reply({ result: { discarded: 1 } }); }
  const part = Number(p.match(/\/parts\/(\d+)\/apply$/)?.[1]);
  if (part) {
    calls.push({ part, ...body }); const now = view(), target = now.parts[part - 1];
    if (staleNext && part === 2) { staleNext = false; current.revision++; return fail(409, "IMPORT_STALE"); }
    if (target.planHash !== body.planHash) return fail(409, "IMPORT_STALE");
    if (needs() && !body.acceptRepeat) return fail(409, "IMPORT_REPEATED");
    const idempotent = applied.has(part);
    if (!idempotent) { const rows = current.plan.filter(row => row.actions.length).slice((part - 1) * PART, part * PART), sum = importSummary(rows, []); applied.set(part, { products: sum.newProducts, variants: sum.newVariants, updates: sum.updates, details: sum.details, entries: sum.entries, units: sum.units, compatibilities: sum.compatibilities }); }
    if (dropNext === part) { dropNext = 0; req.socket.destroy(); return; } // applied, the answer lost
    await new Promise(resolve => setTimeout(resolve, 150)); return reply({ result: { importId: current.importId, part, parts: now.parts.length, counts: applied.get(part), idempotent, finished: applied.size === now.parts.length } });
  }
  unknown.push(`${req.method} ${p}`); return reply({}, 404);
}
const book = (name, rows, extra = []) => { const at = path.join(folder, `${name}.xlsx`); fs.writeFileSync(at, writeXlsx([{ name: "Inventario", rows: [[...IMPORT_COLUMNS.map(column => column.header), ...extra], ...rows.map(row => [...IMPORT_COLUMNS.map(column => row[column.field] ?? null), ...extra.map(() => "x")])] }])); return at; };
const forro = (variant, more = {}) => ({ product: "Forro silicona", variant, price: 25000, cost: 9000, ...more });

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll }) => {
    const screen = () => evaluate("document.body.innerText.replace(/\\s+/g,' ')"), one = selector => `document.querySelector(${JSON.stringify(selector)})`;
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n${(await screen()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    const click = async selector => { await waitFor(`(()=>{const b=${one(selector)};return b&&!b.disabled&&b.getClientRects().length})()`, `botón ${selector}`); await evaluate(`${one(selector)}.click()`); };
    const viewport = width => command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    const go = async () => { await command("Page.navigate", { url: "http://localhost:4338/dashboard/inventario/importar" }); };
    const upload = async at => { await waitFor(`${one("#import-file")}&&!${one("#import-file")}.disabled`, "elegir archivo"); const { root } = await command("DOM.getDocument"), { nodeId } = await command("DOM.querySelector", { nodeId: root.nodeId, selector: "#import-file" }); await command("DOM.setFileInputFiles", { nodeId, files: [at] }); };
    const shot = async name => { const to = process.env.IMPORT_SCREENSHOTS; if (!to) return; fs.mkdirSync(to, { recursive: true }); const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); fs.writeFileSync(path.join(to, `${name}.png`), Buffer.from(data, "base64")); };
    const fits = async label => {
      assert.ok(await evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth"), `no horizontal overflow: ${label}`);
      assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-import-page] button,[data-import-page] a,[data-import-page] label')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().height<44).map(e=>e.textContent.slice(0,40))"), [], `touch targets: ${label}`);
      const page = await screen(); assert.ok(!/IMPORT_|INVALID_|[A-Z]{3,}_[A-Z]{3,}/.test(page), `no raw codes: ${label}`);
    };
    const steps = () => evaluate("[...document.querySelectorAll('[data-import-page] ol[aria-label=Pasos] li')].map(e=>e.dataset.step)");

    for (const width of [1440, 375]) {
      const tag = String(width); reset(); await viewport(width);
      await command("Page.navigate", { url: "http://localhost:4338/dashboard/inventario" }); await click("[data-import-export]"); await waitFor(one("#import-file"), "paso 2");
      assert.equal(await evaluate("location.pathname"), "/dashboard/inventario/importar"); assert.deepEqual(await steps(), ["done", "current", "next", "next"]);
      for (const selector of ["[data-download-template]", "[data-export='1']", "[data-previous-sheet]"]) { const before = downloads.length; await click(selector); await waitFor(`!${one(selector)}.disabled`, selector); await poll(() => downloads.length === before + 1); await waitFor(`!${one(selector)}.disabled`, selector); }
      assert.deepEqual(downloads, ["plantilla-inventario.xlsx", "mi-inventario.xlsx", "hoja-anterior.xlsx"]); await fits(`${tag} descargar`); await shot(`${tag}-1-descargar`);

      // Something that is not an Excel file, and the empty template.
      const fake = path.join(folder, "falso.xlsx"); fs.writeFileSync(fake, "Producto;Precio\nForro;1"); await upload(fake); await waitText("No pudimos leer el archivo"); await fits(`${tag} no es excel`);
      const empty = path.join(folder, "vacia.xlsx"); fs.writeFileSync(empty, templateXlsx()); await upload(empty); await waitText("no tiene filas");

      // A file with errors: each one in its row and column; nothing is kept.
      await upload(book("con-errores", [forro("Samsung A37", { entry: 5 }), forro("Samsung A56", { entry: 5, cost: null }), forro("iPhone 13", { price: "veinte mil" }), { product: "Celular X", kind: "Por unidad (IMEI)", variant: "Negro", price: 900000, cost: 700000, entry: 3 }], ["Proveedor"]));
      await waitFor(one("[data-import-view=ERRORS]"), "errores"); await waitText("Fila 3, columna Costo: falta el costo"); await waitText("Fila 4, columna Precio: el precio «veinte mil» no es válido"); await waitText("No usamos estas columnas porque no son de la plantilla: Proveedor.");
      assert.equal(await evaluate(`${one("[data-filter=errors]")}.getAttribute('aria-pressed')`), "true", "it opens on the rows with errors"); assert.equal(await evaluate(`Boolean(${one("[data-confirm]")})`), false);
      assert.equal(calls.length, 0); assert.deepEqual(await steps(), ["done", "done", "current", "next"]); await waitFor("document.activeElement.id==='review-title'", "foco en el título"); await fits(`${tag} errores`); await shot(`${tag}-2-errores`);
      await click("[data-filter=all]"); await waitFor("document.querySelectorAll('[data-import-row]').length===4", "todas las filas");

      // Without errors: a new product, variants, a price below the offer, stock, a phone without stock and an unchanged row.
      await click("[data-again]");
      await upload(book("sin-errores", [...EXAMPLE_ROWS.map(row => /IMEI/.test(row.kind) ? { ...row, entry: 3 } : row), { product: "Forro silicona", variant: "Samsung A36", sku: "FOR-A36", price: 20000, entry: 4 }, forro("Samsung A37", { entry: 3, models: "Samsung A38, Samsung A39" })]));
      await waitFor(one("[data-import-view=READY]"), "lista para confirmar"); await waitText("pausa la oferta"); await waitText("Entran 4 a"); await waitText("de 7 a 11"); await fits(`${tag} revisar`); await shot(`${tag}-3-revisar`);
      await click("[data-filter=updates]"); await waitFor("document.querySelectorAll('[data-import-row]').length===1", "una actualización"); assert.equal(calls.length, 0, "nothing before confirming");
      await click("[data-confirm]"); await waitFor(one("[data-import-view=APPLIED]"), "listo"); await waitText("Listo, tu inventario está al día"); await waitText("su IMEI"); await waitFor("document.activeElement.id==='review-title'", "foco en el resultado"); assert.equal(calls.length, 1); await fits(`${tag} resultado`); await shot(`${tag}-4-resultado`);

      // The data of the ficha: off it only notes; ticked in «Revisar», the same file again with before → after; the next file starts with it off.
      await click("[data-again]"); await waitFor(`${one("[data-update-details]")}&&!${one("[data-update-details]")}.checked`, "casilla desmarcada"); const last = calls.length;
      await upload(book("ficha", [{ product: "Forro silicona", sku: "FOR-A36", category: "Fundas", brand: "Marca Nueva", description: "Silicona suave.\nInterior de microfibra.", barcode: "7701234567890", warrantyDays: 15, condition: "Usado" }])); await waitFor(one("[data-import-view=NOTHING]"), "sin marcar no cambia nada"); await waitText("marca «Actualizar también los datos de la ficha»");
      assert.equal(await evaluate("document.querySelectorAll('[data-import-details]').length"), 0); await click("[data-update-details]"); await waitFor(one("[data-import-view=READY] [data-update-details]"), "con la ficha"); await waitFor(`${one("[data-update-details]")}.checked`, "marcada");
      for (const change of ["Categoría (todo el producto): Forros → Fundas", "Marca (todo el producto): sin dato → Marca Nueva", "Código de barras: sin dato → 7701234567890", "Garantía: 0 días → 15 días", "Condición: Nuevo → Usado"]) await waitText(change);
      assert.equal(calls.length, last, "nothing before confirming"); await fits(`${tag} ficha`); await shot(`${tag}-7-ficha`); await click("[data-confirm]"); await waitFor(one("[data-import-view=APPLIED]"), "ficha guardada"); await waitText("1 ficha actualizada");
      await click("[data-again]"); await waitFor(`${one("[data-update-details]")}&&!${one("[data-update-details]")}.checked`, "desmarcada otra vez"); await click("[data-update-details]"); await upload(book("ficha-2", [{ product: "Forro silicona", sku: "FOR-A36", brand: "Otra" }])); await waitText("Marca (todo el producto): sin dato → Otra"); await click("[data-confirm]"); await waitFor(one("[data-import-view=APPLIED]"), "marcada al subir");

      // The same entry again: the box first.
      await click("[data-again]"); state.recentEntries = new Set(["i1|4"]); await upload(book("repetida", [{ product: "Forro silicona", variant: "Samsung A36", sku: "FOR-A36", entry: 4 }]));
      await waitFor(one("[data-import-repeat]"), "aviso de repetida"); assert.equal(await evaluate(`${one("[data-confirm]")}.disabled`), true); await fits(`${tag} repetida`); await shot(`${tag}-5-repetida`);
      await click("[data-accept-repeat]"); await click("[data-confirm]"); await waitFor(one("[data-import-view=APPLIED]"), "entrada confirmada"); assert.equal(calls.at(-1).acceptRepeat, true);

      // 450 rows in 3 parts: the answer of the second is lost, the page is loaded again and it goes on.
      await click("[data-again]"); calls = []; state.recentEntries = new Set(); const many = book("muchas", Array.from({ length: 450 }, (_, n) => ({ product: `Vidrio ${Math.floor(n / 90)}`, variant: `Modelo ${n}`, price: 15000, cost: 4000, entry: 1 })));
      await upload(many); await waitText("Página 1 de 9"); dropNext = 2; await click("[data-confirm]"); await waitFor(one("[data-import-page] [role=alert]"), "corte"); await waitText("200 filas de 450 listas"); assert.equal(applied.size, 2);
      await go(); await waitFor(one("[data-import-view=PARTIAL]"), "a medias"); await waitText("400 filas de 450 listas · parte 3 de 3"); await fits(`${tag} a medias`); await shot(`${tag}-6-a-medias`);
      const before = downloads.length; await click("[data-pending]"); await poll(() => downloads.length === before + 1);
      await click("[data-confirm]"); await waitFor(one("[data-import-view=APPLIED]"), "terminada"); assert.deepEqual(calls.map(call => call.part), [1, 2, 3]); await waitText("450 unidades entraron a tu inventario");

      // The inventory changed meanwhile: planned again and confirmed again; then what is left is discarded.
      await click("[data-again]"); calls = []; await upload(many); staleNext = true; await click("[data-confirm]"); await waitText("Tu inventario cambió"); await waitText("200 filas de 450 listas"); await fits(`${tag} cambió`);
      await click("[data-discard]"); await waitText("Lo que ya se aplicó queda en tu inventario."); await fits(`${tag} descartar`); await click("[data-discard-confirm]"); await waitFor(one("#import-file"), "de nuevo al inicio"); assert.equal(current, null);

      // The export uploaded again changes nothing.
      const same = path.join(folder, "igual.xlsx"); fs.writeFileSync(same, exportXlsx([{ ...product, items: [{ ...item, models: [] }] }])); await upload(same); await waitFor(one("[data-import-view=NOTHING]"), "sin cambios"); await fits(`${tag} sin cambios`);
      checks.push(`${tag} px: downloads, a false .xlsx, errors by row and column, preview, confirm, the ficha before → after, repeated entry, 450 rows cut and continued, inventory changed, discard and the export uploaded again`);
    }
    assert.deepEqual(unknown, [], "every request was expected");
  });
  console.log(JSON.stringify({ success: true, checks, productionAccess: false }, null, 2));
} catch (error) { console.log(JSON.stringify({ success: false, checks, unknown, error: error instanceof Error ? (error.stack ?? error.message).slice(0, 3000) : String(error) }, null, 2)); process.exitCode = 1; }
