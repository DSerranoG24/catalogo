import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import ts from "typescript";
import { readSheet } from "read-excel-file/browser";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
const require = createRequire(import.meta.url), previous = Module._extensions[".ts"];
Module._extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
try {
  const { parseDelimited, mapRows, suggestedMapping, readInventoryWorkbook } = require("../lib/inventory-sheet/formats.ts");
  const { inventoryCsv, inventoryXlsx } = require("../../catalog-api/src/services/inventory-export.service.ts");
  const values = [["INV1", "", "00123", "=SUM(A1)", "9223372036854775807", "", "", "0", "8", "", "", "1", "1", ""]];
  const csv = parseDelimited(inventoryCsv(values), ","), parsed = mapRows(csv, suggestedMapping(csv));
  assert.equal(parsed[0].sku, "00123"); assert.equal(parsed[0].name, "=SUM(A1)"); assert.equal(parsed[0].unitSalePrice, "9223372036854775807"); assert.equal(parsed[0].targetStock, ""); assert.equal("currentStock" in parsed[0], false);
  console.log("PASS CSV exact money, formula escaping, SKU zeros and blank target round trip");
  assert.deepEqual(parseDelimited('SKU;Nombre\r\nABC;"Uno;dos\nTres"', ";"), [["SKU", "Nombre"], ["ABC", "Uno;dos\nTres"]]);
  assert.throws(() => parseDelimited('SKU\n"unfinished', ",")); assert.throws(() => parseDelimited("SKU\n" + "ABC\n".repeat(501), ",")); assert.throws(() => mapRows([["a", "b"], ["x", "y"]], ["sku", "sku"]));
  console.log("PASS CSV quotas, quoting, semicolon, multiline and mapping validation");
  const xlsx = inventoryXlsx(values), result = await readInventoryWorkbook(xlsx, (bytes, sheet) => readSheet(bytes, sheet));
  const mapped = mapRows(result.matrix, suggestedMapping(result.matrix)); assert.equal(mapped[0].sku, "00123"); assert.equal(mapped[0].unitSalePrice, "9223372036854775807"); assert.equal(mapped[0].targetStock, "");
  console.log("PASS XLSX generated archive passes bounded reader and preserves text types");
  const files = unzipSync(xlsx); files["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(files["xl/worksheets/sheet1.xml"]).replace('<c r="C2"', '<c r="C2"').replace('</sheetData>', '<row r="3"><c r="C3"><f>1+1</f><v>2</v></c></row></sheetData>'));
  await assert.rejects(readInventoryWorkbook(zipSync(files), (bytes, sheet) => readSheet(bytes, sheet)), /fórmulas/);
  console.log("PASS XLSX formulas rejected before third party matrix parsing");
  const { backendBodyLimit } = require("../lib/backend-proxy-limits.ts"), id = "11111111-1111-4111-8111-111111111111";
  assert.equal(backendBodyLimit("PATCH", ["inventory", "batches", id, "rows"], "application/json"), 256 * 1024);
  assert.equal(backendBodyLimit("PATCH", ["inventory", "batches", "invalid", "rows"], "application/json"), 64 * 1024);
  console.log("PASS larger chunk body exception restricted to exact method/path/type/UUID");
  for (const action of ["preview", "confirm"]) assert.equal(backendBodyLimit("POST", ["products", "catalog", id, "import", action], "application/json"), 64 * 1024);
  assert.equal(backendBodyLimit("POST", ["products", "catalog", id, "photos", "item"], "multipart/form-data; boundary=x"), 5 * 1024 * 1024 + 64 * 1024);
  console.log("PASS C-8: the retired product import and photos keep no larger limit");
  {
    // The real proxy: the Origin is checked before reading the body, and the declared and streamed limits apply (before C-8, in verify-product-import).
    process.env.CATALOG_API_URL = "http://127.0.0.1:1/api";
    const { NextRequest } = require("next/server");
    const route = require("../app/api/backend/[...path]/route.ts");
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response('{"success":true}', { headers: { "content-type": "application/json" } }); };
    const parts = ["inventory", "workbook"], limit = 4 * 1024 * 1024;
    async function request({ size = 70_000, origin = "http://localhost:3001", contentLength, pathParts = parts } = {}) {
      const headers = { "content-type": "application/json" };
      if (origin) headers.origin = origin;
      if (contentLength) headers["content-length"] = String(contentLength);
      const req = new NextRequest("http://localhost:3001/api/backend/" + pathParts.join("/"), { method: "PUT", headers, body: "x".repeat(size) });
      let reads = 0;
      const getReader = req.body.getReader.bind(req.body);
      req.body.getReader = (...args) => { reads++; return getReader(...args); };
      const response = await route.PUT(req, { params: Promise.resolve({ path: pathParts }) });
      return { response, reads };
    }
    try {
      for (const origin of [null, "http://other.invalid"]) { const result = await request({ origin }); assert.equal(result.response.status, 403); assert.equal(result.reads, 0); }
      assert.equal(calls, 0);
      const declared = await request({ contentLength: limit + 1 }); assert.equal(declared.response.status, 413); assert.equal(declared.reads, 0);
      assert.equal((await request({ size: limit + 1 })).response.status, 413);
      assert.equal((await request({ pathParts: ["inventory"] })).response.status, 413);
      assert.equal((await request()).response.status, 200); assert.equal(calls, 1);
    } finally { globalThis.fetch = originalFetch; }
    console.log("PASS actual proxy: Origin before stream read; declared and streaming limits; ordinary JSON unchanged");
  }
} finally { if (previous) Module._extensions[".ts"] = previous; else delete Module._extensions[".ts"]; }
