import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// Inicio with figures: real Chromium and Next proxy, simulated GET /api/dashboard/summary (docs/dashboard-summary.md).
const today = "2026-11-25", generatedAt = "2026-11-25T19:32:00.000Z"; // 14:32 in Bogotá
const series = (days, values = {}) => Array.from({ length: days }, (_, i) => {
  const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - (days - 1) + i);
  const date = d.toISOString().slice(0, 10); return { date, total: values[date] ?? "0" };
});
const week = { "2026-11-19": "620000", "2026-11-20": "680000", "2026-11-21": "720000", "2026-11-22": "650000", "2026-11-23": "780000", "2026-11-24": "754000", "2026-11-25": "845000" };
function summary(days, patch = {}) {
  const base = {
    success: true, generatedAt,
    today: { date: today, salesTotal: "845000", salesCount: 3, yesterdaySalesTotal: "754000" },
    month: { salesTotal: "9000000", costOfSales: "5800000", salesWithoutCostCount: 2, expensesTotal: null, estimatedProfit: "3200000",
      previousMonth: { salesTotal: "8000000", expensesTotal: null, estimatedProfit: "2962963" } },
    attention: { lowStockCount: 5, outOfStockCount: 2, pendingOrdersCount: 4 },
    salesSeries: series(days, week),
    recent: [
      { kind: "SALE", id: randomUUID(), status: "DELIVERED", total: "128000", at: "2026-11-25T19:00:00.000Z", customerName: "Carlos Prueba" },
      { kind: "SALE", id: randomUUID(), status: "CANCELLED", total: "50000", at: "2026-11-25T15:00:00.000Z", customerName: null },
      { kind: "SALE", id: randomUUID(), status: "RETURNED", total: "9007199254740993000", at: "2026-11-24T04:00:00.000Z", customerName: null },
    ],
    setup: { hasInventoryItems: true, hasPublishedCatalog: true, hasSales: true }, modules: { expenses: false },
  };
  return typeof patch === "function" ? patch(base) : { ...base, ...patch };
}
const zeroAccount = days => summary(days, base => ({ ...base,
  today: { date: today, salesTotal: "0", salesCount: 0, yesterdaySalesTotal: "0" },
  month: { salesTotal: "0", costOfSales: "0", salesWithoutCostCount: 0, expensesTotal: null, estimatedProfit: "0", previousMonth: { salesTotal: "0", expensesTotal: null, estimatedProfit: "0" } },
  attention: { lowStockCount: 0, outOfStockCount: 0, pendingOrdersCount: 0 }, salesSeries: series(days), recent: [],
  setup: { hasInventoryItems: false, hasPublishedCatalog: false, hasSales: false } }));

let scenario = days => summary(days), catalogs = [{ id: randomUUID() }], failNext = 0, delays = {};
const requests = [], unknown = [], checks = [], log = [];
let syncFails = 0;
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339");
  req.resume(); await new Promise(resolve => req.on("end", resolve));
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  if (url.pathname === "/api/me") return reply({ user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: new Date().toISOString(), hasLocalPassword: true } });
  if (url.pathname === "/api/catalogs") return reply({ catalogs: catalogs.map(c => ({ ...c, publicId: c.id, name: "Catálogo", slug: c.id, active: true, archivedAt: null })) });
  log.push(`${req.method} ${url.pathname}`);
  // F1b correction A: Inicio asks for generation explicitly before reading the (read-only) summary.
  if (req.method === "POST" && url.pathname === "/api/expenses/scheduled/sync") {
    if (syncFails > 0) { syncFails--; return reply({ success: false, error: "EXPENSE_RETRY_SAME_OPERATION", message: "x" }, 503); }
    return reply({ success: true, result: { generated: 0, pendingCount: 3 } });
  }
  if (url.pathname === "/api/dashboard/summary") {
    const days = Number(url.searchParams.get("days"));
    requests.push(days);
    if (delays[days]) { const wait = delays[days]; delete delays[days]; await new Promise(resolve => setTimeout(resolve, wait)); }
    if (failNext > 0) { failNext--; return reply({ success: false, error: "DASHBOARD_UNAVAILABLE", message: "No se pudo cargar el resumen. Intenta de nuevo." }, 500); }
    return reply(scenario(days));
  }
  unknown.push(`${req.method} ${url.pathname}`); return reply({ message: "No disponible en la prueba." }, 404);
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll }) => {
    const text = () => evaluate("document.querySelector('main')?.innerText ?? ''");
    const norm = s => s.replace(/\s+/g, " ");
    const waitText = async value => { try { await poll(async () => norm(await text()).includes(value)); } catch { throw new Error(`Texto no encontrado: ${value}\n${(await text()).slice(0, 1500)}`); } };
    const gone = async value => poll(async () => !norm(await text()).includes(value));
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 300)); };
    const open = async () => { await command("Page.navigate", { url: "http://localhost:4338/dashboard" }); await poll(() => evaluate(`Boolean(document.querySelector('#chart-title'))||Boolean(document.querySelector('[role="alert"]'))`)); };
    const key = async (name, code, vk) => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk, ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); };
    const pressRange = range => evaluate(`[...document.querySelectorAll('[aria-label="Rango de la gráfica"] button')].find(b=>b.textContent.trim()===${JSON.stringify(`${range} días`)}).click()`);
    const rows = () => evaluate(`document.querySelectorAll('#chart-title ~ * table tbody tr, section[aria-labelledby="chart-title"] table tbody tr').length`);
    const shot = async name => {
      const folder = process.env.DASHBOARD_SCREENSHOTS; if (!folder) return;
      const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64"));
    };

    // Full account, one catalog.
    await viewport(1440);
    await open();
    await waitText("Ventas hoy");
    const main = norm(await text());
    for (const part of ["$ 845.000", "+12% vs ayer", "Utilidad del mes", "$ 3,2 M", "+8% vs mes anterior", "Utilidad estimada con el costo registrado", "2 ventas sin costo",
      "Requiere tu atención", "5 productos con stock bajo", "2 productos agotados", "4 pedidos nuevos", "Ventas de la semana", "Últimos movimientos", "Carlos Prueba", "Sin cliente",
      "Hoy, 14:00", "$ 9.007.199.254.740.993.000", "Tu negocio está seguro con Vitrinaya", "Conectado", "Última actualización: 14:32"]) assert.ok(main.includes(part), part);
    for (const absent of ["Te deben", "Gastos del mes", "fiados", "Fiados", "equipos", "Recibir equipo", "Registrar abono", "Ver todos", "Primeros pasos"]) assert.ok(!main.includes(absent), `${absent} must not appear`);
    assert.equal(await evaluate(`[...document.querySelectorAll('a')].filter(a=>a.textContent.includes('Nueva venta')&&a.getClientRects().length).length`), 1, "a single «Nueva venta»");
    assert.equal(await evaluate(`document.querySelector('a[href="/dashboard/inventario"][class*="underline"]')?.textContent.includes('2 ventas sin costo')`), true, "sales without cost link to Inventario");
    // «Revisar» points to the list until /catalogs answers, then to the only catalog.
    await poll(() => evaluate(`[...document.querySelectorAll('section[aria-labelledby="attention-title"] a')].at(-1)?.getAttribute('href')===${JSON.stringify(`/dashboard/catalogos/${catalogs[0].id}`)}`));
    const actions = await evaluate(`[...document.querySelectorAll('section[aria-labelledby="attention-title"] a')].map(a=>[a.textContent.trim(),a.getAttribute('href')])`);
    assert.deepEqual(actions, [["Ver", "/dashboard/inventario"], ["Ver", "/dashboard/inventario"], ["Revisar", `/dashboard/catalogos/${catalogs[0].id}`]]);
    assert.equal(await rows(), 7);
    const labels = await evaluate(`[...document.querySelectorAll('section[aria-labelledby="chart-title"] [aria-hidden="true"] span')].map(s=>s.textContent.trim()).filter(Boolean)`);
    for (const label of ["620K", "845K", "Lun", "Dom", "Mié"]) assert.ok(labels.includes(label), label);
    // F2a-3b: each row opens its sale in Historial (?venta=<id>).
    const recentLinks = await evaluate(`[...document.querySelectorAll('section[aria-labelledby="recent-title"] li a')].map(a=>a.getAttribute('href'))`);
    assert.equal(recentLinks.length, 3, "one link per recent sale");
    assert.ok(recentLinks.every(href => /^\/dashboard\/ventas\/historial\?venta=[0-9a-f-]{36}$/.test(href)), `rows link to their sale: ${recentLinks}`);
    await shot("inicio-1440");
    checks.push("Full account: Ventas hoy +12% vs ayer with sparkline, Utilidad $ 3,2 M +8% with note and «2 ventas sin costo» → Inventario, no Gastos/Te deben/fiados/equipos, three attention rows (Revisar → the only catalog), 7 labelled bars, recent with «Sin cliente» and amounts > 2^53, each row linking to its sale in Historial (?venta=), footer 14:32, one «Nueva venta»");

    // Several catalogs: «Revisar» goes to the list.
    catalogs = [{ id: randomUUID() }, { id: randomUUID() }];
    await open(); await waitText("4 pedidos nuevos");
    await poll(() => evaluate(`[...document.querySelectorAll('section[aria-labelledby="attention-title"] a')].at(-1)?.getAttribute('href')==='/dashboard/catalogos'`));
    checks.push("Several catalogs: «Revisar» links to /dashboard/catalogos");

    // Expenses module on (API and menu): the violet card appears and Inicio offers «Registrar gasto».
    scenario = days => summary(days, base => ({ ...base, modules: { expenses: true }, month: { ...base.month, expensesTotal: "980000", previousMonth: { ...base.month.previousMonth, expensesTotal: "980000" } } }));
    await open(); await waitText("Utilidad del mes");
    await waitText("Gastos del mes");
    const withExpenses = norm(await text());
    assert.ok(withExpenses.includes("$ 980.000") && withExpenses.includes("Igual que el mes anterior"));
    assert.equal(await evaluate(`document.querySelectorAll('section[aria-labelledby="figures-title"] article').length`), 3);
    assert.equal(await evaluate(`[...document.querySelectorAll('section[aria-labelledby="quick-actions"] a')].map(a=>a.getAttribute('href')).join()`), "/dashboard/gastos,/dashboard/inventario");
    checks.push("modules.expenses=true with Gastos enabled: violet «Gastos del mes» card ($ 980.000, igual que el mes anterior), three figure cards, «Registrar gasto» quick action");

    // F1b: sync runs before the summary; «Requiere tu atención» shows the scheduled-payment rows with «Ver» → Gastos.
    const syncs = log.filter(entry => entry === "POST /api/expenses/scheduled/sync").length;
    assert.ok(syncs >= 1, "Inicio syncs scheduled payments");
    assert.ok(log.indexOf("POST /api/expenses/scheduled/sync") < log.indexOf("GET /api/dashboard/summary"), "sync before the first summary read");
    scenario = days => summary(days, base => ({ ...base, modules: { expenses: true, scheduledExpenses: true }, month: { ...base.month, expensesTotal: "980000", previousMonth: { ...base.month.previousMonth, expensesTotal: "980000" } },
      attention: { ...base.attention, scheduledDueSoonCount: 2, scheduledOverdueCount: 1 } }));
    const mark = log.length;
    await open(); await waitText("2 pagos vencen esta semana"); await waitText("1 pago vencido");
    const afterOpen = log.slice(mark);
    assert.ok(afterOpen.indexOf("POST /api/expenses/scheduled/sync") >= 0 && afterOpen.indexOf("POST /api/expenses/scheduled/sync") < afterOpen.indexOf("GET /api/dashboard/summary"), "each opening syncs before reading");
    const scheduledRows = await evaluate(`[...document.querySelectorAll('section[aria-labelledby="attention-title"] a')].filter(a=>a.getAttribute('href')==='/dashboard/gastos').map(a=>a.getAttribute('aria-label'))`);
    assert.deepEqual(scheduledRows, ["Ver: 1 pago vencido", "Ver: 2 pagos vencen esta semana"]);
    assert.ok(norm(await text()).includes("$ 980.000"), "scheduled payments never change the expense figure");
    scenario = days => summary(days, base => ({ ...base, modules: { expenses: true, scheduledExpenses: true }, month: { ...base.month, expensesTotal: "0", previousMonth: { ...base.month.previousMonth, expensesTotal: "0" } },
      attention: { ...base.attention, scheduledDueSoonCount: 1, scheduledOverdueCount: 0 } }));
    await open(); await waitText("1 pago vence esta semana"); assert.ok(!norm(await text()).includes("vencido"), "zero rows are hidden");
    // Correction C: a failed sync never blocks Inicio; a discreet notice explains the rows may be incomplete.
    syncFails = 1;
    await open(); await waitText("Ventas hoy"); await waitText("No pudimos actualizar los gastos fijos");
    assert.equal(await evaluate(`document.querySelectorAll('[role="alert"]').length`), 0, "the notice is discreet (status, not alert)");
    await open(); await gone("No pudimos actualizar los gastos fijos");
    await shot("inicio-f1b-1440");
    checks.push("F1b: POST /expenses/scheduled/sync before every summary read; «1 pago vencido» and «2 pagos vencen esta semana» with «Ver» → /dashboard/gastos (singular forms, zero rows hidden); expense figure unchanged; failed sync → summary still shown with a discreet notice");
    scenario = days => summary(days, base => ({ ...base, modules: { expenses: true }, month: { ...base.month, expensesTotal: "980000", previousMonth: { ...base.month.previousMonth, expensesTotal: "980000" } } }));
    await open(); await waitText("Gastos del mes");

    // Card grid follows the visible cards: 3 in one row from lg, 2 columns on tablet, 1 on mobile; 2 cards side by side.
    const cardRows = async () => { const tops = await evaluate(`[...document.querySelectorAll('section[aria-labelledby="figures-title"] article')].map(a=>Math.round(a.getBoundingClientRect().top))`); return tops.map(t => tops.filter(x => Math.abs(x - t) <= 2).length); };
    for (const [width, expected] of [[1440, [3, 3, 3]], [1024, [3, 3, 3]], [768, [2, 2, 1]], [375, [1, 1, 1]]]) {
      await viewport(width); await waitText("Gastos del mes");
      assert.deepEqual(await cardRows(), expected, `three cards at ${width}px`);
      assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), `no overflow with three cards at ${width}px`);
    }
    scenario = days => summary(days);
    await viewport(1440); await open(); await waitText("Utilidad del mes");
    for (const [width, expected] of [[1440, [2, 2]], [1024, [2, 2]], [768, [2, 2]], [375, [1, 1]]]) { await viewport(width); assert.deepEqual(await cardRows(), expected, `two cards at ${width}px`); }
    await viewport(1440);
    checks.push("Figure grid: three cards in one row at 1440 and 1024 px, 2+1 at 768 px, stacked at 375 px; two cards side by side from 768 px");

    // F2-3: «Te deben» with the Cartera block; no link while the Cartera page does not exist; «n cuentas vencidas» without a button.
    const cartera = { debtTotal: "1100000", debtCustomers: 6, overdueTotal: "680000", overdueCount: 3, pendingOrderBalance: "0", creditTotal: "100000" };
    scenario = days => summary(days, base => ({ ...base, modules: { expenses: true, receivables: true }, receivables: cartera,
      month: { ...base.month, expensesTotal: "980000", previousMonth: { ...base.month.previousMonth, expensesTotal: "980000" } } }));
    await open(); await waitText("Te deben"); await waitText("3 cuentas vencidas");
    const figures = await evaluate(`[...document.querySelectorAll('section[aria-labelledby="figures-title"] h3')].map(h=>h.textContent)`);
    assert.deepEqual(figures, ["Ventas hoy", "Utilidad del mes", "Te deben", "Gastos del mes"], "the design's order");
    const owed = norm(await evaluate(`document.querySelector('[data-figure="Te deben"]').closest('article').innerText`));
    assert.ok(owed.includes("$ 1,1 M") && owed.includes("Vencido: $ 680.000") && owed.includes("6 clientes te deben"), owed);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-receivables-overdue]')).color`), "rgb(180, 35, 24)", "overdue in red");
    // F2-4b: the card opens Cartera; the row's «Cobrar» opens Cartera filtered by overdue.
    assert.deepEqual(await evaluate(`[...document.querySelector('[data-figure="Te deben"]').closest('article').querySelectorAll('a')].map(a=>a.getAttribute('href'))`), ["/dashboard/cartera"], "the card links to Cartera");
    assert.deepEqual(await evaluate(`[...[...document.querySelectorAll('section[aria-labelledby="attention-title"] li')].find(li=>li.innerText.includes('cuentas vencidas')).querySelectorAll('a')].map(a=>[a.textContent.trim(),a.getAttribute('href')])`),
      [["Cobrar", "/dashboard/cartera?filtro=vencidos"]], "the row's «Cobrar» opens the overdue customers");
    // F2-4c: «Registrar abono» among the quick actions, in the design's order (gasto, abono, producto), only with Cartera.
    const quickActions = () => evaluate(`[...document.querySelectorAll('section[aria-labelledby="quick-actions"] a')].map(a=>[a.textContent.trim(),a.getAttribute('href')])`);
    assert.deepEqual(await quickActions(), [["Registrar gasto", "/dashboard/gastos"], ["Registrar abono", "/dashboard/cartera?abonar=elegir"], ["Agregar producto", "/dashboard/inventario"]], "quick action «Registrar abono» → Cartera");
    for (const [width, expected] of [[1440, [4, 4, 4, 4]], [1024, [4, 4, 4, 4]], [768, [2, 2, 2, 2]], [375, [1, 1, 1, 1]]]) {
      await viewport(width); assert.deepEqual(await cardRows(), expected, `four cards at ${width}px`);
      assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), `no overflow with four cards at ${width}px`);
      if (width === 1440 || width === 375) await shot(`inicio-f23-${width}`);
    }
    await viewport(1440);
    scenario = days => summary(days, base => ({ ...base, modules: { expenses: false, receivables: true }, receivables: { ...cartera, debtTotal: "250000", debtCustomers: 1, overdueTotal: "0", overdueCount: 0 } }));
    await open(); await waitText("Te deben"); await waitText("Nada vencido");
    assert.ok(!norm(await text()).includes("cuenta vencida"), "zero overdue accounts: no row");
    await shot("inicio-f23-sin-vencido-1440");
    scenario = days => summary(days);
    await open(); await waitText("Utilidad del mes"); await gone("Te deben");
    assert.ok(!norm(await text()).includes("cuentas vencidas"));
    assert.ok(!(await quickActions()).some(([label]) => label === "Registrar abono"), "older API: no «Registrar abono»");
    scenario = days => summary(days, base => ({ ...base, modules: { expenses: false, receivables: false }, receivables: cartera }));
    await open(); await waitText("Utilidad del mes"); await gone("Te deben");
    assert.ok(!(await quickActions()).some(([label]) => label === "Registrar abono"), "module off: no «Registrar abono»");
    checks.push("F2-3/F2-4b: «Te deben» between Utilidad and Gastos ($ 1,1 M, «Vencido: $ 680.000» in red, «6 clientes te deben»), linking to Cartera; «3 cuentas vencidas» with «Cobrar» → Cartera?filtro=vencidos; four cards in one row at 1440/1024, 2×2 at 768, stacked at 375; nothing overdue → «Nada vencido» and no row; without the block (older API) the card and row are hidden. F2-4c: quick actions «Registrar gasto», «Registrar abono» (→ /dashboard/cartera?abonar=elegir) and «Agregar producto»; «Registrar abono» hidden with an older API or the module off");

    // Zero attention rows, negative profit, no previous data.
    scenario = days => summary(days, base => ({ ...base, attention: { lowStockCount: 0, outOfStockCount: 0, pendingOrdersCount: 0 },
      month: { ...base.month, salesWithoutCostCount: 0, estimatedProfit: "-5000", previousMonth: { salesTotal: "0", expensesTotal: null, estimatedProfit: "0" } } }));
    await open(); await waitText("Todo en orden");
    const calm = norm(await text());
    assert.ok(calm.includes("-$ 5.000") && calm.includes("Sin datos del periodo anterior") && !calm.includes("ventas sin costo"));
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-figure="Utilidad del mes"]')).color`), "rgb(180, 35, 24)", "negative in red, never hidden");
    assert.equal(await evaluate(`document.querySelectorAll('section[aria-labelledby="attention-title"] li').length`), 0);
    checks.push("All attention rows in zero → «Todo en orden»; negative profit shown as -$ 5.000 in red; previous period 0 → «Sin datos del periodo anterior»");

    // New account: first steps on top, figures in zero still shown.
    scenario = zeroAccount;
    await open(); await waitText("Primeros pasos");
    const fresh = norm(await text());
    assert.ok(fresh.indexOf("Primeros pasos") < fresh.indexOf("Ventas hoy"), "first steps above the figures");
    assert.equal((fresh.match(/Pendiente/g) ?? []).length, 3);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('section[aria-labelledby="first-steps-title"] a')].map(a=>a.getAttribute('href'))`), ["/dashboard/inventario", "/dashboard/catalogos", "/dashboard/ventas"]);
    assert.ok(fresh.includes("$ 0") && fresh.includes("Todavía no hay ventas confirmadas.") && fresh.includes("Todo en orden"));
    await shot("inicio-cuenta-nueva-1440");
    checks.push("New account: «Primeros pasos» with three pending tasks and links, figures in zero below");

    // Fast range change: the slow 30-day reply must not replace the 90-day chart.
    scenario = days => summary(days);
    await open(); await waitText("Ventas hoy");
    delays[30] = 1500;
    await pressRange(30); await pressRange(90);
    await poll(async () => (await rows()) === 90);
    await new Promise(resolve => setTimeout(resolve, 1800));
    assert.equal(await rows(), 90, "late 30-day reply ignored");
    await waitText("Ventas de los últimos 90 días");
    assert.equal(await evaluate(`[...document.querySelectorAll('[aria-label="Rango de la gráfica"] button')].map(b=>b.getAttribute('aria-pressed')).join()`), "false,false,true");
    assert.ok(!norm(await text()).includes("845K"), "no per-bar labels at 90 days");
    // Keyboard on the chart shows one day's value.
    await evaluate(`document.querySelector('section[aria-labelledby="chart-title"] [tabindex="0"]').focus()`);
    await key("ArrowLeft", "ArrowLeft", 37);
    await poll(async () => norm(await evaluate(`document.querySelector('#chart-current').innerText`)).includes("Martes, 24 de noviembre: $ 754.000"));
    await key("End", "End", 35);
    await poll(async () => norm(await evaluate(`document.querySelector('#chart-current').innerText`)).includes("Miércoles, 25 de noviembre: $ 845.000"));
    assert.notEqual(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), "none", "visible focus on the chart");
    checks.push("Range 30 → 90 quickly with a slow 30-day reply: chart keeps 90 days; 90 days hides bar labels; arrows/End show the day's value (aria-live)");

    // Error with data: alert, data kept, retry; invalid contract is an error too.
    failNext = 1;
    await pressRange(7);
    await waitText("No se pudo actualizar el resumen.");
    assert.ok(norm(await text()).includes("Mostramos las últimas cifras cargadas.") && norm(await text()).includes("$ 845.000") && norm(await text()).includes("Sin conexión"));
    await evaluate(`[...document.querySelectorAll('main button')].find(b=>b.textContent.trim()==='Reintentar').click()`);
    await gone("No se pudo actualizar el resumen."); await waitText("Conectado"); await poll(async () => (await rows()) === 7);
    scenario = days => summary(days, base => ({ ...base, today: { ...base.today, salesTotal: 845000 } }));
    await pressRange(30);
    await waitText("No se pudo actualizar el resumen.");
    scenario = days => summary(days);
    // Error without data: message and retry from scratch.
    failNext = 1;
    await open(); await waitText("No se pudo cargar el resumen");
    assert.ok(!norm(await text()).includes("Ventas hoy"));
    await evaluate(`[...document.querySelectorAll('main button')].find(b=>b.textContent.trim()==='Reintentar').click()`);
    await waitText("Ventas hoy");
    checks.push("Errors: with data the alert keeps the last figures and «Reintentar» recovers; a reply outside the contract is an error; without data a clear message and retry");

    // Focus refresh at most once a minute.
    await open(); await waitText("Ventas hoy");
    const before = requests.length;
    await evaluate(`window.dispatchEvent(new Event('focus'))`); await new Promise(r => setTimeout(r, 400));
    assert.equal(requests.length, before, "no refresh within a minute");
    await evaluate(`(()=>{const real=Date.now;Date.now=()=>real()+61000;window.dispatchEvent(new Event('focus'));})()`);
    await poll(() => requests.length === before + 1);
    checks.push("Tab focus refreshes the summary only after a minute");

    // Layout: no overflow and targets ≥ 44 px.
    for (const width of [375, 768, 1024, 1440]) {
      await viewport(width); await open(); await waitText("Ventas hoy");
      const overflow = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
      assert.ok(overflow <= 0, `overflow ${overflow}px at ${width}`);
      const small = await evaluate(`[...document.querySelectorAll('main a, main button')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().height<44).map(e=>e.textContent.trim())`);
      assert.deepEqual(small, [], `targets at ${width}`);
      if (width === 375) await shot("inicio-375");
    }
    await command("Emulation.clearDeviceMetricsOverride");
    checks.push("No horizontal overflow and targets ≥ 44 px at 375, 768, 1024 and 1440 px");

    assert.deepEqual(unknown, []);
    assert.ok(requests.every(days => [7, 30, 90].includes(days)));
    console.log(JSON.stringify({ checks, summaryRequests: requests.length, productionAccess: false, simulatedApi: true }, null, 2));
  }, { browser: "chrome", sandbox: false });
} catch (error) { console.error(error); process.exitCode = 1; }
