import assert from "node:assert/strict";
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import ts from "typescript";
import { zipSync, strToU8, strFromU8, Zip, ZipDeflate } from "fflate";

// C-8: the import of catalog products was retired; its ZIP and XML defenses stay, because «Importar / Exportar Excel» reads with them
// (lib/inventory-import/reader.ts, I-11). Before C-8 this was verify-product-import.mjs.
const require = createRequire(import.meta.url);
// Test-only transpilation: use the already installed TypeScript compiler, not a new runner.
const previous = Module._extensions[".ts"];
Module._extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(output.outputText, filename);
};
const { verifyAndUnzip } = require("../lib/product-import/zip.ts");
const { inspectXml } = require("../lib/product-import/xml-guard.ts");
const { XLSX_LIMITS } = require("../lib/product-import/contracts.ts");
const results = [];
async function check(name, work) { await work(); results.push(name); console.log("PASS " + name); }
const hasCode = code => error => error?.code === code;
const base = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "xl/workbook.xml": strToU8("<workbook/>") }, { level: 6 });
function forgedSizes(bytes, size, selected = () => true) {
  const result = bytes.slice(), view = new DataView(result.buffer);
  let cursor = view.getUint32(result.length - 6, true);
  const count = view.getUint16(result.length - 12, true);
  for (let i = 0; i < count; i++) {
    if (selected(i)) {
      view.setUint32(cursor + 24, size, true);
      view.setUint32(view.getUint32(cursor + 42, true) + 22, size, true);
    }
    cursor += 46 + view.getUint16(cursor + 28, true) + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
  }
  return result;
}


try {
  await check("DTD, malformed XML and unknown entities are rejected", async () => {
    assert.throws(() => inspectXml(strToU8('<!DOCTYPE a [<!ENTITY x "x">]><a/>')), hasCode("XML_INVALID"));
    assert.throws(() => inspectXml(strToU8('<a><b></a>')), hasCode("XML_INVALID"));
    assert.throws(() => inspectXml(strToU8('<a>&unknown;</a>')), hasCode("XML_INVALID"));
  });
  await check("entry limit activates on real emitted bytes despite forged tiny declared sizes", () => {
    const bomb = zipSync({ "bomb.bin": new Uint8Array(XLSX_LIMITS.entry + 1) });
    assert.ok(bomb.length < XLSX_LIMITS.compressed);
    assert.throws(() => verifyAndUnzip(bomb), hasCode("ZIP_ENTRY_LIMIT"));
    assert.throws(() => verifyAndUnzip(forgedSizes(bomb, 1)), hasCode("ZIP_ENTRY_LIMIT"));
  });
  await check("total limit activates on real emitted bytes across entries with forged sizes", () => {
    const data = new Uint8Array(XLSX_LIMITS.entry);
    const bomb = zipSync({ "a.bin": data, "b.bin": data, "c.bin": data });
    assert.throws(() => verifyAndUnzip(forgedSizes(bomb, 1, index => index === 2)), hasCode("ZIP_TOTAL_LIMIT"));
    assert.throws(() => verifyAndUnzip(bomb), hasCode("ZIP_TOTAL_LIMIT"));
  });
  await check("64 entries, ZIP64, encryption, path traversal, CRC and structure defenses", () => {
    assert.throws(() => verifyAndUnzip(zipSync(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`${i}.xml`, new Uint8Array()])))), hasCode("ZIP_ENTRIES_LIMIT"));
    const zip64 = base.slice(); new DataView(zip64.buffer).setUint16(zip64.length - 12, 65535, true);
    assert.throws(() => verifyAndUnzip(zip64), hasCode("ZIP64_UNSUPPORTED"));
    const encrypted = base.slice(), ev = new DataView(encrypted.buffer), cd = ev.getUint32(encrypted.length - 6, true);
    ev.setUint16(cd + 8, 1, true); assert.throws(() => verifyAndUnzip(encrypted), hasCode("ZIP_ENCRYPTED"));
    assert.throws(() => verifyAndUnzip(zipSync({ "../evil.xml": strToU8("x") })), hasCode("ZIP_INVALID"));
    const badCrc = base.slice(), cv = new DataView(badCrc.buffer), cp = cv.getUint32(badCrc.length - 6, true);
    cv.setUint32(cp + 16, 0, true); cv.setUint32(14, 0, true);
    assert.throws(() => verifyAndUnzip(badCrc), hasCode("ZIP_INVALID"));
    assert.throws(() => verifyAndUnzip(base.subarray(0, base.length - 1)), hasCode("ZIP_INVALID"));
  });
  await check("valid streaming ZIP data descriptors work", () => {
    const chunks = [], zip = new Zip((error, data) => { if (error) throw error; chunks.push(data); });
    const entry = new ZipDeflate("test.xml"); zip.add(entry); entry.push(strToU8("<a/>"), true); zip.end();
    const bytes = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
    let offset = 0; for (const part of chunks) { bytes.set(part, offset); offset += part.length; }
    assert.equal(strFromU8(verifyAndUnzip(bytes).files["test.xml"]), "<a/>");
  });
  console.log(JSON.stringify({ passed: results.length, failed: 0, quotas: XLSX_LIMITS }, null, 2));
} finally { if (previous) Module._extensions[".ts"] = previous; else delete Module._extensions[".ts"]; }
