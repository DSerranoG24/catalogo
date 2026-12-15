import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): «Importar / Exportar Excel» with the real reader, proxy, API and PostgreSQL:
// a file with an error, the same one corrected in two parts with an answer lost and a reload, and the export uploaded again.
export async function verifyInventoryImport({ freshBudget, press, command, evaluate, poll, text, db, folder, base, requireApi, ownerId, pass, setStage }) {
  const { writeXlsx } = requireApi("./dist/services/xlsx-writer.js"), { IMPORT_COLUMNS } = requireApi("./dist/services/inventory-import-sheet.js");
  const has = selector => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  const open = async selector => { await command("Page.navigate", { url: `${base}/dashboard/inventario/importar` }); await poll(() => has(selector), 60000); };
  const file = async (name, rows) => { const at = path.join(folder, name); await fs.writeFile(at, writeXlsx([{ name: "Inventario", rows: [IMPORT_COLUMNS.map(column => column.header), ...rows.map(row => IMPORT_COLUMNS.map(column => row[column.field] ?? null))] }])); return at; };
  const upload = async at => { const { root } = await command("DOM.getDocument"), { nodeId } = await command("DOM.querySelector", { nodeId: root.nodeId, selector: "#import-file" }); await command("DOM.setFileInputFiles", { nodeId, files: [at] }); await poll(() => has("[data-import-view]"), 60000); };
  const stored = () => db.inventoryBatch.findMany({ where: { userId: ownerId, inputHash: { startsWith: "IMP2:" } }, orderBy: { createdAt: "asc" } });
  const rows = Array.from({ length: 210 }, (_, n) => ({ product: `Importado ${Math.floor(n / 70) + 1}`, category: "Importados E2E", variant: `Modelo ${n + 1}`, sku: `IMP-${n + 1}`, price: 25000, cost: 9000, minimumStock: 1, entry: 2, ...(n === 0 ? { models: "Samsung A36, Samsung A37" } : {}) }));

  setStage("IMPORT_REAL_FILE_WITH_AN_ERROR_WRITES_NOTHING"); await freshBudget(); await open("#import-file");
  await upload(await file("con-error.xlsx", [rows[0], { ...rows[1], cost: null }])); assert.ok(await has("[data-import-view=ERRORS]"));
  assert.match(await text(), /Fila 3, columna Costo: falta el costo/); assert.equal(await db.inventoryItem.count({ where: { sku: "IMP-1" } }), 0); assert.equal((await stored()).length, 0); pass();

  setStage("IMPORT_REAL_FILE_IN_PARTS_ANSWER_LOST_RELOAD_AND_CONTINUE"); await press("[data-again]"); await poll(() => has("#import-file"));
  await upload(await file("importar.xlsx", rows)); assert.ok(await has("[data-import-view=READY]")); assert.equal(await db.inventoryItem.count({ where: { sku: "IMP-1" } }), 0, "the preview changes nothing");
  setStage("IMPORT_REAL_FILE_IN_PARTS_ANSWER_LOST_RELOAD_AND_CONTINUE", true);
  await command("Fetch.enable", { patterns: [{ urlPattern: "*/api/backend/inventory/imports/*/apply", requestStage: "Response" }] });
  await press("[data-confirm]"); await poll(() => has("[role=alert]"), 60000); await command("Fetch.disable");
  assert.deepEqual((await stored()).map(batch => batch.status), ["APPLIED", "READY"]);
  await open("[data-import-view=PARTIAL]"); assert.match(await text(), /200 filas de 210 listas/);
  await press("[data-confirm]"); await poll(() => has("[data-import-view=APPLIED]"), 60000);
  const items = await db.inventoryItem.findMany({ where: { userId: ownerId, sku: { startsWith: "IMP-" } }, include: { movements: true, commercialTerms: true } });
  assert.equal(items.length, 210); assert.ok(items.every(item => item.stock === 2 && item.movements.length === 1 && /^Importación del \d{2}\/\d{2}/.test(item.movements[0].reason) && item.commercialTerms.unitSalePrice === 25000n && item.commercialTerms.referenceUnitCost === 9000n));
  assert.equal(await db.inventoryProduct.count({ where: { ownerId, name: { startsWith: "Importado " } } }), 3); pass();
  const batches = await stored(), imported = { importId: batches[0].inputHash.split(":")[1], planHash: batches[0].planHash };

  setStage("IMPORT_EXPORT_UPLOADED_AGAIN_CHANGES_NOTHING"); await freshBudget(); await open("[data-export]");
  const exported = await evaluate("(async()=>{const r=await fetch('/api/backend/inventory/imports/export');return {status:r.status,name:r.headers.get('content-disposition'),bytes:[...new Uint8Array(await r.arrayBuffer())]}})()");
  assert.equal(exported.status, 200); assert.match(exported.name, /filename="[^"]+\.xlsx"/); const at = path.join(folder, "exportado.xlsx"); await fs.writeFile(at, Buffer.from(exported.bytes));
  const movements = await db.inventoryMovement.count(); await upload(at); assert.ok(await has("[data-import-view=NOTHING]")); assert.equal(await db.inventoryMovement.count(), movements);
  await command("Page.navigate", { url: `${base}/dashboard/inventario` }); await poll(() => evaluate("document.querySelector('h1')?.textContent==='Inventario'")); pass();
  return imported;
}
