// M-1 (docs/catalog-contract.md, 13): the colours, the sections and the texts of the store with its own brand. The colours answer the same as the server:
// both read docs/store-brand-color-cases.json. Run by `npm test`.
import assert from "node:assert/strict";
import { linesOf, reserveLines } from "../lib/text-lines.mjs";
import { readFileSync } from "node:fs";
import { PAGE, brandPalette, buttonOf, colorProblems, contrast, coverButtons, findModels, hexColor, nameParts, normalizeDesign, serviceMessage } from "../lib/store-brand.mjs";
import { BRAND_SHORTCUTS, brandProblems, exampleTexts, parseBrand, parseDesignData, previewDesign } from "../lib/store-brand-editor.mjs";
import { parseOwnerStore, storeFailure } from "../lib/owner-store-ui.mjs";

// The lines reserved for a text before its letter arrives.
const letter = { weight: 900, size: 34, spacing: -1.6 }, lines = (text, width) => linesOf(text, { ...letter, width });
assert.deepEqual([lines("Corto", 291), lines("Protege tu celular con estilo.", 291), lines("Todo para tu celular en un solo lugar.", 291), lines("", 291)], [1, 2, 3, 1]);
assert.equal(lines("á", 291), lines("a", 291)); assert.ok(lines("Superextraordinariamentelargo", 200) > 1, "a word that does not fit is cut"); assert.ok(lines("Todo para tu celular en un solo lugar.", 236) >= 3, "narrower, never fewer");
assert.deepEqual(Object.keys(reserveLines("Hola", { weight: 700, phone: { size: 13, margins: 32 }, computer: { size: 13, width: 1208 } })), ["--n0", "--n1", "--n2", "--n3", "--n4", "--n5"]);
const cases = JSON.parse(readFileSync(new URL("../../docs/store-brand-color-cases.json", import.meta.url), "utf8"));
assert.ok(cases.length >= 30);
for (const row of cases) {
  const problem = (field, colors) => colorProblems({ brand: "#2F6BFF", accent: "#C8FF2E", background: row.background, ...colors }).find(item => item.field === field)?.suggestion ?? null;
  assert.deepEqual([buttonOf(row.color), problem("brand", { brand: row.color }), problem("accent", { accent: row.color })], [{ fill: row.fill, text: row.text }, row.brand, row.accent], `${row.color} ${row.background}`);
}

// The design, colour by colour.
const design = brandPalette({ brand: "#2F6BFF", accent: "#C8FF2E", background: "DARK" });
assert.deepEqual([design.page, design.raised, design.panel, design.text, design.muted, design.accent, design.coverMid], ["#070B18", "#0E1630", "#111A36", "#E8ECF7", "#8A97B8", "#C8FF2E", "#1531A9"]);
const near = (left, right, most) => [1, 3, 5].every(at => Math.abs(parseInt(left.slice(at, at + 2), 16) - parseInt(right.slice(at, at + 2), 16)) <= most);
assert.ok(near(design.brand, "#2F6BFF", 3) && near(design.link, "#22D3FF", 2), "the eye does not tell them from the ones of the design");

// Any colour that is accepted gives a store that is read, on both backgrounds.
const steps = ["00", "3C", "78", "B4", "F0"], hue = ["#E11D48", "#FACC15", "#22C55E", "#06B6D4", "#6D28D9", "#FF00FF", "#FFFF00", "#00FF00", "#FFFFFF", "#0A0F1E"];
for (const color of [...hue, ...steps.flatMap(r => steps.flatMap(g => steps.map(b => `#${r}${g}${b}`)))]) for (const background of ["DARK", "LIGHT"]) {
  const first = { brand: color, accent: color, background }, fix = Object.fromEntries(colorProblems(first).map(row => [row.field, row.suggestion])), colors = { ...first, ...fix };
  assert.deepEqual(colorProblems(colors), [], `${color}: the suggestion is accepted`);
  const p = brandPalette(colors), read = [[p.text, p.page], [p.text, p.panel], [p.muted, p.page], [p.muted, p.raised], [p.muted, p.panel], [p.chip, p.page], [p.faint, p.page], [p.onBrand, p.brand], [p.onAccent, p.accent], [p.link, p.page], [p.glow, "#12204A"], [p.glow, "#0F1A3D"], [p.accentText, "#0C142E"], [p.accentText, "#070B18"], ["#FFFFFF", p.coverTop], ["#C5D2F5", p.coverMid]];
  for (const [index, [front, behind]] of read.entries()) assert.ok(contrast(front, behind) >= 4.5, `${color} ${background} ${index}: ${front} on ${behind} ${contrast(front, behind)}`);
}
for (const shortcut of BRAND_SHORTCUTS) assert.deepEqual(colorProblems(shortcut), [], shortcut.name);
assert.equal(BRAND_SHORTCUTS.length, 9, "the eight palettes and the one of the design"); assert.equal(PAGE.DARK, "#070B18");
assert.deepEqual([" 2f6bff", "#2F6BFF ", "#2F6", "azul", ""].map(hexColor), ["#2F6BFF", "#2F6BFF", null, null, null]);

// What the store receives.
const brand = { colors: { brand: "#2F6BFF", accent: "#C8FF2E", background: "DARK" }, identity: { name: "VOLTINIX", highlight: "X", slogan: null }, notice: { enabled: true, text: "Hoy" }, cover: { enabled: true, title: "Protege", highlight: null, subtitle: null, buttons: [], bannerId: "b2" },
  benefits: { enabled: true, items: [{ icon: "RAYO", title: "Rápido", text: null }] }, phones: { enabled: true, title: "¿Para qué celular buscas?" }, bestSellers: { enabled: true, title: "Lo más vendido" }, service: { enabled: true, title: "Lo reparamos", text: null, detail: null, items: [], message: "Hola" }, footer: { enabled: true } };
const data = { models: [{ name: "Galaxy A15", products: [0, 1, 9] }, { name: "IP 15", products: [] }], bestSellerIds: ["p2", "otro"], hasService: true, images: [{ id: "b2", title: "Banner", imageUrl: "https://example.invalid/b2" }] }, ids = ["p1", "p2"];
const seen = change => normalizeDesign(previewDesign({ ...brand, ...change }, data), ids), full = seen({});
assert.deepEqual([full.notice, full.cover.imageUrl, full.phones.models, full.bestSellers.productIds, full.service.title, full.footer], [{ text: "Hoy" }, "https://example.invalid/b2", [{ name: "Galaxy A15", productIds: ids }], ["p2"], "Lo reparamos", true]);
for (const section of ["notice", "cover", "benefits", "phones", "bestSellers", "service"]) assert.equal(seen({ [section]: { ...brand[section], enabled: false } })[section], null, `${section} off`);
assert.equal(seen({ footer: { enabled: false } }).footer, false);
const bare = normalizeDesign(previewDesign(brand, { models: [], bestSellerIds: [], hasService: false, images: [] }), ids);
assert.deepEqual([bare.phones, bare.bestSellers, bare.service, bare.cover.imageUrl], [null, null, null, null], "on, and with nothing to show");
assert.equal(normalizeDesign({ ...previewDesign(brand, data), colors: { brand: "red", accent: "#C8FF2E", background: "DARK" } }), null); assert.equal(normalizeDesign(undefined), null); assert.equal(normalizeDesign({ template: "OTRA" }), null);
assert.deepEqual(Object.values(normalizeDesign({ template: "TECNOLOGICA", version: 3, colors: brand.colors, identity: brand.identity })).slice(4, 10), [null, null, null, null, null, null], "the short answer of the cart");
assert.ok(!JSON.stringify(full).match(/units|sold|cantidad/i));

// Texts and links.
assert.deepEqual([nameParts("VOLTINIX", "X"), nameParts("Celulares DSerrano", "dserrano"), nameParts("Voltinix", null), nameParts("Voltinix", "z")], [["VOLTINI", "X", ""], ["Celulares ", "DSerrano", ""], ["Voltinix", "", ""], ["Voltinix", "", ""]]);
const buttons = [{ text: "a", target: "CATEGORY", categoryId: "c1" }, { text: "b", target: "CATEGORY", categoryId: "c2" }, { text: "c", target: "OFFERS", categoryId: null }, { text: "d", target: "WHATSAPP", categoryId: null }, { text: "e", target: "PRODUCTS", categoryId: null }];
assert.deepEqual(coverButtons(buttons, { categoryIds: ["c1"], hasOffers: false, whatsapp: false }).map(row => row.text), ["a", "e"]);
assert.equal(serviceMessage("Hola, quiero cotizar. ", "Cambio de pantalla"), "Hola, quiero cotizar. Servicio: Cambio de pantalla."); assert.equal(serviceMessage("Hola"), "Hola");
assert.deepEqual(findModels([{ name: "Samsung Galaxy A15" }, { name: "IP 15 Pro" }], "ip15").map(row => row.name), ["IP 15 Pro"]);

// The editor.
assert.deepEqual(brandProblems(brand), {}); assert.deepEqual(brandProblems(exampleTexts(brand)), {});
const wrong = brandProblems({ ...brand, colors: { ...brand.colors, brand: "#0A0F1E", accent: "volt" }, notice: { enabled: true, text: " " }, cover: { ...brand.cover, title: "", buttons: [{ text: "", target: "CATEGORY", categoryId: null }] } });
assert.deepEqual(Object.keys(wrong).sort(), ["colors.accent", "cover.buttons.0.categoryId", "cover.buttons.0.text", "cover.title", "notice.text"]);
assert.match(brandProblems({ ...brand, colors: { ...brand.colors, brand: "#0A0F1E" } })["colors.brand"], /muy oscuro/);
assert.equal(parseBrand({ result: { result: { active: true, saved: true, version: 2, brand }, idempotent: false } }).version, 2); assert.throws(() => parseBrand({ result: { brand: {} } }), /apariencia/);
assert.deepEqual(parseDesignData(undefined), { models: [], bestSellerIds: [], hasService: false, images: [] });
const row = { id: "s", publicId: "s", name: "Tienda", slug: "s", template: "GRID", published: true, missing: [], ...Object.fromEntries(["description", "logoUrl", "nit", "quotationTerms", "whatsappPhone", "whatsappMessage", "phone", "address", "businessHours", "instagramUrl", "facebookUrl", "tiktokUrl", "email", "mapUrl", "themePreset", "layoutPreset", "archivedAt"].map(key => [key, null])) };
assert.equal(parseOwnerStore({ result: { store: { ...row, designTemplate: "TECNOLOGICA" } } }).template, "TECNOLOGICA"); assert.equal(parseOwnerStore({ result: { store: row } }).template, "GRID");
for (const code of ["INVALID_BRAND", "BRAND_COLOR_CONTRAST", "BRAND_TARGET_INVALID", "BRAND_VERSION_CONFLICT"]) assert.ok(!storeFailure({ status: 409, code }).title.includes("_"));
console.log("Marca de la tienda: colores iguales a los del servidor, contraste de 4,5:1 en toda la tienda, secciones y textos correctos.");
