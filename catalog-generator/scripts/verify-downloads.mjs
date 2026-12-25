import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// I-13: the test browsers ran on the owner's computer and left their files in the real Downloads folder. Two rules, without a browser:
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), read = file => fs.readFileSync(path.join(root, file), "utf8");
// 1. Every script that opens a browser refuses downloads before the first page. A suite that needs one allows it in its own folder.
const launchers = fs.readdirSync(path.join(root, "scripts")).filter(name => name.endsWith(".mjs") && /remote-debugging-port=/.test(read(`scripts/${name}`)) && name !== path.basename(fileURLToPath(import.meta.url)));
assert.ok(launchers.length >= 11, "los scripts que abren un navegador");
for (const name of launchers) assert.match(read(`scripts/${name}`), /await refuseDownloads\(command\)/, `scripts/${name} abre un navegador y no llama a refuseDownloads (scripts/browser-port.mjs)`);
// 2. The panel saves files only in these places, all of them behind a click or a submit. Check a new one before adding it.
const places = [];
const walk = dir => { for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) { const file = `${dir}/${entry.name}`; if (entry.isDirectory()) walk(file); else if (/\.(tsx?|mjs)$/.test(entry.name) && /\.download\s*=|\sdownload(=|>|\s*\/>)|setAttribute\(\s*["']download/.test(read(file))) places.push(file); } };
for (const dir of ["app", "components", "lib"]) walk(dir);
assert.deepEqual(places.sort(), ["components/inventory-v2/ImportPage.tsx", "components/legal/ContactDraftForm.tsx", "components/service/ReceiptSheet.tsx"]);
console.log(`Downloads: ${launchers.length} test browsers refuse them; the panel saves files in ${places.length} known places`);
