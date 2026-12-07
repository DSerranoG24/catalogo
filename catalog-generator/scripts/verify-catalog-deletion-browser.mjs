import assert from "node:assert/strict";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";

// C-1b: «Eliminar catálogo definitivamente» (list and inside the catalog) and «Imágenes sin uso» of /admin. Simulated API on loopback.
const id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const catalogOf = (n, name, archivedAt = null) => ({ id: id(n), publicId: id(n), name, slug: `tienda-${n}`, template: "TECH", active: true, archivedAt, logoUrl: null });
let catalogs = [catalogOf(1, "1Hora"), catalogOf(2, "1Hora"), catalogOf(3, "Con ventas"), catalogOf(4, "Archivado", "2026-12-01T00:00:00Z")];
const counts = { products: 2, photos: 1, categories: 3, banners: 2, reviews: 4, orders: 13, files: 6, ordersWithSale: 0 };
const writes = [], checks = [];
let failures = [], orphanReply, routeMissing = false;
const review = { listId: "2026-12-07T12:00:00.000Z", listHash: "a".repeat(64), bucket: "product-images", reviewed: 40, recent: 3, queued: 1, limit: 200, total: 230, totalBytes: 5_242_880,
  files: Array.from({ length: 200 }, (_, n) => ({ path: `${id(5)}/${id(6)}/${String(n).padStart(8, "0")}-1111-4111-8111-111111111111.png`, bytes: 20_480, uploadedAt: "2026-10-01T12:00:00.000Z" })),
  unknown: { total: 1, files: [{ path: "manual/foto.png", bytes: null, uploadedAt: "2026-10-01T12:00:00.000Z" }] } };

async function handler(req, res) {
  const { pathname } = new URL(req.url, "https://127.0.0.1:4339");
  const reply = (data, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const catalog = catalogs.find(row => pathname.startsWith(`/api/catalogs/${row.id}`));
  if (req.method === "GET") {
    if (pathname === "/api/me") return reply({ user: { email: "fixture@example.invalid", emailVerifiedAt: "2026-10-27T00:00:00Z", hasLocalPassword: true } });
    if (pathname === "/api/catalogs") return reply({ catalogs });
    if (pathname.endsWith("/deletion-preview")) return routeMissing ? reply({ success: false, error: "ROUTE_NOT_FOUND" }, 404)
      : reply({ preview: { name: catalog.name, slug: catalog.slug, ...counts, ordersWithSale: catalog.name === "Con ventas" ? 2 : 0 } });
    if (pathname.endsWith("/featured")) return reply({ products: [], selectedCount: 0, validCount: 0, visible: false, warning: null });
    if (pathname.endsWith("/banners")) return reply({ banners: [] });
    if (pathname.endsWith("/list")) return reply({ products: [], page: 1, pageSize: 24, totalProducts: 0, totalFiltered: 0, totalPages: 1, needsCompletionCount: 0 });
    if (pathname.startsWith("/api/categories/catalog/")) return reply({ categories: [] });
    if (catalog) return reply({ catalog });
    if (pathname === "/api/admin/access") return reply({ success: true });
    if (pathname === "/api/admin/storage/orphans") return orphanReply ? reply(...orphanReply) : reply({ success: true, review });
    return reply({ message: "No disponible en la prueba" }, 404);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  writes.push({ method: req.method, pathname, body });
  const failure = failures.shift();
  if (failure) return reply(...failure);
  if (pathname.endsWith("/delete-permanently")) { catalogs = catalogs.filter(row => row !== catalog); return reply({ success: true, idempotent: false, deleted: counts }); }
  if (pathname === "/api/admin/storage/orphans/delete") return reply({ success: true, queued: 200, remaining: 30 });
  return reply({ message: "No encontrado" }, 404);
}

await privatePanelFixture(handler, async ({ command, evaluate, poll, click, fill }) => {
  const origin = "http://localhost:4338";
  const text = () => evaluate("document.body.innerText");
  const dialog = () => evaluate(`document.querySelector('[role="alertdialog"]')?.innerText ?? ""`);
  const waitDialog = value => poll(async () => (await dialog()).includes(value));
  const closed = () => poll(() => evaluate(`!document.querySelector('[role="alertdialog"]')`));
  const submit = label => evaluate(`(()=>{const b=[...document.querySelectorAll('[role="alertdialog"] button')].find(e=>e.textContent.trim()===${JSON.stringify(label)});return b?(b.disabled?"disabled":(b.click(),"clicked")):"missing"})()`);
  const enabled = label => evaluate(`(()=>{const b=[...document.querySelectorAll('[role="alertdialog"] button')].find(e=>e.textContent.trim()===${JSON.stringify(label)});return Boolean(b)&&!b.disabled})()`);
  const open = (name, index = 0) => evaluate(`document.querySelectorAll('button[aria-label="Eliminar ${name} definitivamente"]')[${index}].click()`);
  const size = width => command("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 600 });
  const fits = async name => assert.ok(await evaluate(`(()=>{const r=document.querySelector('[role="alertdialog"]').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth})()`), name);
  const noGreen = async name => {
    // The emerald of the original palette: green clearly above red and blue, on any visible colour of the dialog.
    const green = await evaluate(`[...document.querySelectorAll('[role="alertdialog"],[role="alertdialog"] *')].flatMap(e=>{const s=getComputedStyle(e);return [s.color,s.backgroundColor,s.borderTopColor]}).filter(c=>{const m=c.match(/[\\d.]+/g).map(Number);return c.startsWith('rgb')&&m[3]!==0&&m[1]>m[0]+12&&m[1]>m[2]+12})`);
    assert.deepEqual(green, [], name);
  };

  await size(1280); await command("Page.navigate", { url: `${origin}/dashboard/catalogos` });
  await poll(async () => (await text()).includes("Con ventas"));
  await open("1Hora"); await waitDialog("Pedidos");
  const shown = await dialog();
  for (const value of ["«1Hora» (/tienda-1)", "Productos\n2", "Fotos de productos\n1", "Pedidos\n13", "Banners\n2", "Tus clientes, tus ventas y tu inventario se conservan"]) assert.ok(shown.includes(value), value);
  for (const width of [320, 390, 1280]) { await size(width); await fits(`dialog ${width}`); }
  await noGreen("dialog without the old green");
  assert.equal(await submit("Eliminar definitivamente"), "disabled");
  for (const wrong of ["1hora", "1Hor", "Con ventas"]) { await fill("#delete-catalog-name", wrong); assert.equal(await enabled("Eliminar definitivamente"), false, wrong); }
  assert.equal(writes.length, 0); checks.push("summary, sizes, colours and exact name");

  // A lost answer keeps the key; the retry is the same request.
  failures = [[{ message: "No se pudo completar la operación. Inténtalo de nuevo." }, 500]];
  await fill("#delete-catalog-name", "1Hora"); await poll(() => enabled("Eliminar definitivamente")); await submit("Eliminar definitivamente"); await waitDialog("Inténtalo de nuevo");
  await submit("Eliminar definitivamente"); await closed();
  await poll(async () => (await text()).includes("Catálogo eliminado. Sus imágenes se borrarán"));
  assert.equal(writes.length, 2); assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual([writes[0].method, writes[0].pathname, writes[0].body.name], ["POST", `/api/catalogs/${id(1)}/delete-permanently`, "1Hora"]); assert.match(writes[0].body.operationId, /^[0-9a-f-]{36}$/);
  assert.equal(await evaluate(`document.querySelectorAll('button[aria-label="Eliminar 1Hora definitivamente"]').length`), 1, "the other catalog with the same name stays");
  checks.push("retry with the same key; only that catalog leaves the list");

  await open("Con ventas"); await waitDialog("2 pedidos de este catálogo se convirtieron en ventas");
  assert.equal(await submit("Eliminar definitivamente"), "missing"); assert.equal(await evaluate(`Boolean(document.querySelector("#delete-catalog-name"))`), false);
  await submit("Cerrar"); await closed();
  routeMissing = true; await open("Archivado"); await waitDialog("se está publicando"); routeMissing = false;
  await submit("Reintentar"); await waitDialog("Pedidos"); await submit("Cancelar"); await closed();
  assert.equal(writes.length, 2); checks.push("blocked by sales; frontend before its API; archived catalogs too");

  // Inside the catalog.
  await command("Page.navigate", { url: `${origin}/dashboard/catalogos/${id(2)}` });
  await poll(async () => (await text()).includes("Tienda y diseño")); await click("Tienda y diseño");
  await poll(async () => (await text()).includes("Antes verás qué se borra")); await click("Eliminar definitivamente"); await waitDialog("Pedidos");
  await fill("#delete-catalog-name", "1Hora"); await poll(() => enabled("Eliminar definitivamente")); await submit("Eliminar definitivamente");
  await poll(() => evaluate(`location.pathname==="/dashboard/catalogos"`)); await poll(async () => (await text()).includes("Con ventas"));
  assert.equal(writes[2].pathname, `/api/catalogs/${id(2)}/delete-permanently`); assert.notEqual(writes[2].body.operationId, writes[0].body.operationId);
  checks.push("button inside the catalog returns to the list");

  // Platform administrator.
  await command("Page.navigate", { url: `${origin}/admin` });
  await poll(async () => (await text()).includes("Imágenes sin uso")); assert.ok(!(await text()).includes("sin uso (")); // nothing is reviewed until asked
  await click("Revisar almacenamiento"); await poll(async () => (await text()).includes("230 archivos sin uso (5 MB)"));
  assert.ok((await text()).includes("Recientes, sin revisar: 3")); assert.ok((await text()).includes("manual/foto.png"));
  await click("Borrar estos 200 archivos"); await waitDialog("200 archivos"); await noGreen("orphans dialog");
  await fill("#orphans-word", "eliminar"); assert.equal(await enabled("Borrar"), false);
  await fill("#orphans-word", "ELIMINAR"); await poll(() => enabled("Borrar"));
  failures = [[{ error: "ORPHAN_LIST_CHANGED", message: "El almacenamiento cambió desde esta lista y no se borró nada. Vuelve a revisarlo." }, 409]];
  await submit("Borrar"); await closed(); await poll(async () => (await text()).includes("El almacenamiento cambió desde esta lista"));
  assert.ok(!(await text()).includes("manual/foto.png"), "a refused list disappears"); assert.ok(!(await text()).includes("ORPHAN_LIST"));
  await click("Revisar almacenamiento"); await poll(async () => (await text()).includes("230 archivos sin uso"));
  await click("Borrar estos 200 archivos"); await waitDialog("200 archivos"); await fill("#orphans-word", "ELIMINAR"); await poll(() => enabled("Borrar")); await submit("Borrar"); await closed();
  await poll(async () => (await text()).includes("200 archivos en cola") && (await text()).includes("Quedan 30"));
  assert.deepEqual(writes.at(-1).body, { listId: review.listId, listHash: review.listHash, confirmation: "ELIMINAR" });
  for (const width of [320, 1280]) { await size(width); assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"), `admin ${width}`); }
  orphanReply = [{ message: "No se pudo revisar el almacenamiento. No se borró nada." }, 503];
  await click("Revisar almacenamiento"); await poll(async () => (await text()).includes("No se pudo revisar el almacenamiento"));
  checks.push("orphans: list, word, changed list, limit per execution and failure");
});
console.log(JSON.stringify({ success: true, checks }, null, 2));
