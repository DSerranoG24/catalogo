import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// I-13: a download only happens after an explicit click of the owner. Real Chromium and Next proxy, simulated API: in and out of
// Inventario and Importar with an import left halfway, reloads, the periods of Inicio and an API that falls and comes back.
// Three signals: the requests that answer a file, the clicks on a[download] made by the page, and the files that reach the folder.
const TODAY = "2026-12-21", checks = [], pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const shift = (day, n) => { const date = new Date(`${day}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + n); return date.toISOString().slice(0, 10); };
const row = (number, part, done) => ({ row: number, product: `Forro ${number}`, variant: "", sku: "", isNew: true, part, done, actions: ["CREATE_PRODUCT"], errors: [], warnings: [], models: [], details: [], price: null, cost: null, minimumStock: null, entry: null, repeat: false });
const counts = { products: 1, variants: 1, updates: 0, details: 0, entries: 0, units: 0, compatibilities: 0 };
const halfway = { importId: "11111111-1111-4111-8111-111111111111", status: "PARTIAL", updateDetails: false, repeatedFile: null, needsRepeatConfirmation: false,
  parts: [{ part: 1, rows: 1, planHash: "a", status: "APPLIED", counts }, { part: 2, rows: 1, planHash: "b", status: "PENDING", counts: null }],
  summary: { rows: 2, withErrors: 0, withWarnings: 0, unchanged: 0, newProducts: 2, newVariants: 2, updates: 0, details: 0, entries: 0, units: 0, compatibilities: 0, valueAtCost: "0", repeatedEntries: 0, newCategories: [], newModels: [] }, rows: [row(2, 1, true), row(3, 2, false)] };
const figures = (from, to) => ({ from, to, salesTotal: "0", salesCount: 0, costOfSales: "0", grossProfit: "0", expensesTotal: null, netProfit: "0" });
function summary(query) {
  const days = Number(query.get("days"));
  return { success: true, generatedAt: `${TODAY}T18:00:00.000Z`, today: { date: TODAY, salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" },
    month: { salesTotal: "0", costOfSales: "0", salesWithoutCostCount: 0, expensesTotal: null, estimatedProfit: "0", previousMonth: { salesTotal: "0", expensesTotal: null, estimatedProfit: "0" } },
    attention: { lowStockCount: 0, outOfStockCount: 0, pendingOrdersCount: 0 }, salesSeries: Array.from({ length: days }, (_, n) => ({ date: shift(TODAY, n + 1 - days), total: "0" })), recent: [],
    setup: { hasInventoryItems: true, hasPublishedCatalog: true, hasSales: true }, modules: { expenses: false },
    period: { key: query.get("periodo") ?? "hoy", ...figures(TODAY, TODAY), salesWithoutCostCount: 0, undelivered: { count: 0, total: "0" }, previous: figures(shift(TODAY, -1), shift(TODAY, -1)) } };
}

let mode = "up"; // "503" and "cut" (the connection drops) are an API that is down
const files = [], refused = [], seen = [];
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339"), p = url.pathname.replace("/api", ""); req.resume(); await new Promise(resolve => req.on("end", resolve));
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  const isFile = /^\/inventory\/imports\/(template|export|previous-sheet|[^/]+\/pending)$|receipt$|^\/inventory\/export/.test(p);
  seen.push(p); if (isFile) files.push(p);
  if (mode === "cut") { refused.push(p); return req.socket.destroy(); }
  if (mode === "503") { refused.push(p); return reply({ success: false, error: "SERVICE_UNAVAILABLE", message: "x" }, 503); }
  if (isFile) { res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${p.endsWith("/pending") ? "filas-por-importar" : "plantilla-inventario"}.xlsx"` }); return res.end("archivo de prueba"); }
  if (p === "/me") return reply({ user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: new Date().toISOString(), hasLocalPassword: true } });
  if (p === "/expenses/scheduled/sync") return reply({ success: true, result: { generated: 0, pendingCount: 0 } });
  if (p === "/dashboard/summary") return reply(summary(url.searchParams));
  if (p === "/inventory/imports") return reply({ result: { current: halfway, previousSheet: true, export: { products: 1, variants: 1, files: 1 } } });
  if (p === "/inventory/categories") return reply({ result: { categories: [] } });
  if (p === "/inventory/products") return reply({ result: { products: [], page: 1, hasMore: false } });
  return reply({ error: "NOT_FOUND", message: "x" }, 404);
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-downloads-"));
try {
  await privatePanelFixture(api, async ({ command, evaluate, poll }) => {
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n${(await evaluate("document.body.innerText")).slice(0, 1500)}`); } };
    const one = selector => `document.querySelector(${JSON.stringify(selector)})`, partial = one("[data-pending]");
    const press = async (expression, label) => { await waitFor(`(()=>{const e=${expression};return e&&!e.disabled&&e.getClientRects().length})()`, label); await evaluate(`${expression}.click()`); };
    const button = text => `[...document.querySelectorAll('main button')].find(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getClientRects().length)`;
    const inventory = async () => { await waitFor(`location.pathname==='/dashboard/inventario'&&${one("[data-import-export]")}`, "Inventario"); };
    const open = async route => { await command("Page.navigate", { url: `http://localhost:4338${route}` }); };
    const clicks = () => evaluate("Number(sessionStorage.getItem('download-clicks')??0)");
    // Late effects also count: the page is left alone before looking.
    const quiet = async label => { await pause(1200); assert.deepEqual({ requests: files, clicks: await clicks(), files: fs.readdirSync(folder) }, { requests: [], clicks: 0, files: [] }, `descarga sin clic: ${label}`); };

    await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
    await command("Page.addScriptToEvaluateOnNewDocument", { source: `(()=>{const count=()=>sessionStorage.setItem('download-clicks',Number(sessionStorage.getItem('download-clicks')??0)+1);const native=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.hasAttribute('download'))count();return native.call(this)};addEventListener('click',event=>{if(event.isTrusted&&event.target.closest?.('a[download]'))count()},true)})()` });

    for (const width of [1440, 375]) {
      await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
      await open("/dashboard/inventario"); await inventory();
      for (let turn = 0; turn < 3; turn++) {
        await press(one("[data-import-export]"), "Importar / Exportar"); await waitFor(partial, "importación a medias");
        await press(one("[data-import-page] a[href='/dashboard/inventario']"), "volver a Inventario"); await inventory();
      }
      await evaluate("history.back()"); await waitFor(partial, "atrás"); await evaluate("history.forward()"); await inventory(); await quiet(`${width}: entrar y salir`);

      for (const route of ["/dashboard/inventario/importar", "/dashboard/inventario"]) for (let turn = 0; turn < 2; turn++) {
        await open(route); await waitFor(route.endsWith("importar") ? partial : one("[data-import-export]"), route); await command("Page.reload", { ignoreCache: true }); await pause(300); await waitFor(route.endsWith("importar") ? partial : one("[data-import-export]"), `recargar ${route}`);
      }
      await quiet(`${width}: recargar`);

      await open("/dashboard"); for (const label of ["Ayer", "7 días", "Este mes", "Hoy"]) { const before = seen.length; await press(button(label), label); await poll(() => seen.slice(before).includes("/dashboard/summary")); }
      await quiet(`${width}: periodos de Inicio`);

      // The API falls with the page open and while it loads, and comes back: by «Reintentar», by reloading and by itself.
      for (const down of ["503", "cut"]) {
        await open("/dashboard/inventario/importar"); await waitFor(partial, "antes de la caída"); mode = down; const before = refused.length;
        await evaluate("dispatchEvent(new Event('offline'));dispatchEvent(new Event('online'));dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'))");
        await command("Page.reload"); await poll(() => refused.slice(before).includes("/inventory/imports")); await waitFor(button("Reintentar"), "aviso de la caída");
        mode = "up"; await evaluate("dispatchEvent(new Event('online'));dispatchEvent(new Event('focus'))"); await quiet(`${width}: ${down}, la API vuelve`);
        await press(button("Reintentar"), "Reintentar"); await waitFor(partial, "de vuelta"); await quiet(`${width}: ${down}, Reintentar`);
        await command("Page.reload"); await pause(300); await waitFor(partial, "recargada"); await quiet(`${width}: ${down}, recargar`);
      }

      // The other way: a click while the API is down does not download later on its own, and one click downloads one file.
      mode = "503"; await press(one("[data-pending]"), "filas que faltan"); await waitFor(one("[data-import-page] [role=alert]"), "aviso del clic"); assert.equal(files.length, 1); files.length = 0;
      mode = "up"; await quiet(`${width}: clic fallido y la API vuelve`);
      await press(one("[data-pending]"), "un clic"); await poll(() => fs.existsSync(path.join(folder, "filas-por-importar.xlsx"))); await pause(1200);
      assert.deepEqual([files.length, await clicks(), fs.readdirSync(folder)], [1, 1, ["filas-por-importar.xlsx"]], "un clic, un archivo");
      files.length = 0; fs.rmSync(path.join(folder, "filas-por-importar.xlsx")); await evaluate("sessionStorage.removeItem('download-clicks')");
      await command("Page.reload"); await pause(300); await waitFor(partial, "recargar después de descargar"); await quiet(`${width}: recargar después de descargar`);
      checks.push(`${width} px: Inventario ⇄ Importar, reloads, periods, API down (503 and cut) and back: no downloads; one click, one file`);
    }
  });
  console.log(JSON.stringify({ checks }, null, 2));
} finally { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
