import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { brandSchema, saveBrandSchema, type StoreBrand } from "../schemas/store-brand.schema";
import { buttonOf, colorProblems, contrast, COVER, PAGE, SHAPE_CONTRAST, TEXT_CONTRAST, type BrandBackground } from "./brand-colors";
import { storePage, storeView, type StoreCatalog, type StoreReferenceWithVariants, type StoreVariant } from "./public-store";
import { bestSellerIds, DEFAULT_BRAND, DESIGN_TEMPLATE, phoneModels, publicDesign, resolveBrand } from "./store-brand";

const DAY = "2026-12-23", url = (file: string) => `https://example.invalid/${file}`;
const variant = (id: string, change: Partial<StoreVariant> = {}): StoreVariant => ({
  id, condition: "NEW", stock: 10, minimumStock: 0, archivedAt: null, attribute1Name: null, attribute1Value: null, attribute2Name: null, attribute2Value: null, attribute3Name: null, attribute3Value: null,
  commercialTerms: { unitSalePrice: 50_000n, offerPrice: null, offerStartsOn: null, offerEndsOn: null }, images: [{ id: `photo-${id}`, storagePath: `${id}.webp`, alt: null }], ...change,
});
const reference = (id: string, change: Partial<StoreReferenceWithVariants> = {}): StoreReferenceWithVariants => ({
  id, name: `Referencia ${id}`, brand: null, description: null, kind: "QUANTITY", status: "ACTIVE", storeHidden: false, internalUse: false, featuredAt: null, category: null, images: [], variants: [variant(`${id}-v`)], ...change,
});
const catalog = (change: Partial<StoreCatalog> = {}): StoreCatalog => ({
  id: "catalog", userId: "owner", publicId: "public", name: "Tienda", slug: "tienda", description: null, logoUrl: null, whatsappPhone: "+573000000000", whatsappMessage: null, phone: null, address: null, businessHours: null,
  instagramUrl: null, facebookUrl: null, tiktokUrl: null, email: null, mapUrl: null, template: "GRID", themePreset: null, layoutPreset: null, designTemplate: DESIGN_TEMPLATE, brand: null, brandVersion: 3, banners: [], ...change,
});
const data = { models: [{ name: "Galaxy A15", products: [0] }], bestSellerIds: ["1"], hasService: true };

test("colours: the shared table of cases (the panel answers the same), light on light and saturated ones included", () => {
  const cases = JSON.parse(readFileSync(path.resolve(__dirname, "../../../docs/store-brand-color-cases.json"), "utf8")) as { color: string; background: BrandBackground; fill: string; text: string; brand: string | null; accent: string | null }[];
  assert.ok(cases.length >= 30);
  for (const { color, background, ...expected } of cases) {
    const problems = colorProblems({ brand: color, accent: color, background }), of = (field: string) => problems.find(problem => problem.field === field)?.suggestion ?? null;
    assert.deepEqual({ ...buttonOf(color), brand: of("brand"), accent: of("accent") }, expected, `${color} ${background}`);
  }
  assert.deepEqual(buttonOf("#C8FF2E"), { fill: "#C8FF2E", text: "#070B18" });
  assert.equal(buttonOf("#2F6BFF").text, "#FFFFFF");
});

test("colours: any button is read at 4.5:1 and keeps its colour to the eye; a refused colour comes with one that passes", () => {
  for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) {
    const color = `#${[r, g, b].map(value => value.toString(16).padStart(2, "0")).join("")}`.toUpperCase(), { fill, text } = buttonOf(color);
    assert.ok(contrast(fill, text) >= TEXT_CONTRAST, color); assert.ok(contrast(fill, color) < 1.06, color);
    for (const background of ["DARK", "LIGHT"] as const) for (const { field, suggestion, message } of colorProblems({ brand: color, accent: color, background })) {
      assert.ok(contrast(suggestion, field === "brand" ? PAGE[background] : COVER) >= SHAPE_CONTRAST, `${color} → ${suggestion}`); assert.match(message, /^Este color/);
      assert.deepEqual(colorProblems({ brand: suggestion, accent: suggestion, background }).filter(problem => problem.field === field), [], "the suggestion is accepted");
    }
  }
});

test("what is saved: colours with six digits, texts that fit in one line, up to two buttons and four benefits; nothing else", () => {
  assert.deepEqual(brandSchema.parse(DEFAULT_BRAND), DEFAULT_BRAND, "the brand by default is valid");
  assert.deepEqual(colorProblems(DEFAULT_BRAND.colors), []);
  const refused = (change: (brand: any) => void) => { const brand = structuredClone(DEFAULT_BRAND); change(brand); assert.equal(brandSchema.safeParse(brand).success, false, String(change)); };
  for (const color of ["red", "#FFF", "#12345G", "rgb(1,2,3)", "#2F6BFF;background:url(x)", "", null]) refused(brand => { brand.colors.brand = color; });
  refused(brand => { brand.colors.background = "BLUE"; }); refused(brand => { brand.colors.extra = "#000000"; }); refused(brand => { brand.extra = {}; }); refused(brand => { delete brand.service; });
  refused(brand => { brand.cover.title = " "; }); refused(brand => { brand.cover.title = "x".repeat(61); }); refused(brand => { brand.notice.text = "a\nb"; }); refused(brand => { brand.identity.slogan = "x".repeat(61); });
  refused(brand => { brand.cover.buttons = Array(3).fill(brand.cover.buttons[0]); }); refused(brand => { brand.cover.buttons[0] = { text: "Ver", target: "https://example.invalid", categoryId: null }; });
  refused(brand => { brand.cover.buttons[0] = { text: "Ver", target: "CATEGORY", categoryId: null }; }); refused(brand => { brand.cover.bannerId = "otro"; });
  refused(brand => { brand.benefits.items = Array(5).fill(brand.benefits.items[0]); }); refused(brand => { brand.benefits.items[0].icon = "<svg>"; }); refused(brand => { brand.service.items = Array(5).fill({ name: "Pantalla", detail: null }); });
  const tidy = brandSchema.parse({ ...DEFAULT_BRAND, colors: { ...DEFAULT_BRAND.colors, brand: " #2f6bff " }, identity: { name: "  ", highlight: null, slogan: " Hola " } });
  assert.deepEqual([tidy.colors.brand, tidy.identity], ["#2F6BFF", { name: null, highlight: null, slogan: "Hola" }]);
  assert.equal(saveBrandSchema.safeParse({ operationId: "x", expectedVersion: 0, brand: DEFAULT_BRAND }).success, false);
  assert.deepEqual(resolveBrand(null), DEFAULT_BRAND);
  assert.deepEqual(resolveBrand({ notice: { enabled: true, text: "Hoy" }, cover: { title: 3 } }), { ...DEFAULT_BRAND, notice: { enabled: true, text: "Hoy" } }, "a section that is not understood is the one by default, alone");
});

test("sections: each one needs to be on and to have something to show; the text of one that is off never leaves the server", () => {
  const design = (change: Partial<StoreBrand> = {}, rest = data) => publicDesign({ brand: { ...DEFAULT_BRAND, ...change } as never, brandVersion: 3 }, rest, [{ id: "00000000-0000-4000-8000-000000000001", imageUrl: "https://example.invalid/b" }]);
  const full = design({ notice: { enabled: true, text: "Hoy" } });
  assert.deepEqual([full.notice, full.phones?.models[0]?.name, full.bestSellers?.productIds, full.service?.items.length, full.footer], [{ text: "Hoy" }, "Galaxy A15", ["1"], 4, true]);
  assert.equal(design({}, { ...data, models: [] }).phones, null, "without compatibilities there is no «¿Para qué celular buscas?»");
  assert.equal(design({}, { ...data, hasService: false }).service, null, "without a workshop there is no block of service");
  assert.equal(design({}, { ...data, bestSellerIds: [] }).bestSellers, null);
  const hidden = { ...DEFAULT_BRAND, notice: { enabled: false, text: "SECRETO" }, cover: { ...DEFAULT_BRAND.cover, enabled: false, title: "SECRETO" }, benefits: { enabled: false, items: [{ icon: "RAYO" as const, title: "SECRETO", text: null }] },
    phones: { enabled: false, title: "SECRETO" }, bestSellers: { enabled: false, title: "SECRETO" }, service: { ...DEFAULT_BRAND.service, enabled: false, title: "SECRETO" }, footer: { enabled: false } };
  assert.ok(!JSON.stringify(design(hidden)).includes("SECRETO"));
  const bannerId = "00000000-0000-4000-8000-000000000001";
  assert.equal(design({ cover: { ...DEFAULT_BRAND.cover, bannerId } }).cover?.imageUrl, "https://example.invalid/b");
  assert.equal(design({ cover: { ...DEFAULT_BRAND.cover, bannerId: bannerId.replace("1", "2") } }).cover?.imageUrl, null, "a banner that is gone leaves the drawing");
});

test("«Lo más vendido»: by units, only what the store shows, and never how many", () => {
  const rows = [reference("a"), reference("b", { variants: [variant("b1"), variant("b2")] }), reference("c", { storeHidden: true }), reference("d"), reference("e"), reference("f"), reference("g")];
  const sold = new Map([["a-v", 7177], ["b1", 4000], ["b2", 5005], ["c-v", 99_999], ["d-v", 0], ["e-v", 3], ["f-v", 3], ["g-v", 1]]);
  const ids = bestSellerIds(rows, sold);
  assert.deepEqual(ids, ["b", "a", "e", "f"], "the units of a reference are the ones of its variants; hidden, unsold and the fifth are out");
  const text = JSON.stringify(storePage(catalog(), rows, DAY, url, { ...data, bestSellerIds: ids }));
  assert.ok(!/7177|9005|4000[^-]|5005|units|sold/.test(text), "no figure of the sales is in the answer");
});

test("phones: only with compatibilities; the most sold first, also the phone that a sold variant is of by its name", () => {
  const fits = (...names: string[]) => names.map(name => ({ name, labels: [name] }));
  const rows = [reference("a", { name: "Vidrio 9D", variants: [variant("a1", { compatibleModels: fits("Galaxy A15", "Galaxy A16") }), variant("a2", { compatibleModels: fits("Galaxy A16") })] }),
    reference("b", { name: "Forro", variants: [variant("b1", { attribute1Name: "Modelo", attribute1Value: "iPhone 15 Pro", compatibleModels: [] })] }), reference("c", { storeHidden: true, variants: [variant("c1", { compatibleModels: fits("Oculto") })] })];
  const known = [{ names: ["iPhone 15"], brandNames: ["Apple"] }, { names: ["iPhone 15 Pro"], brandNames: ["Apple"] }];
  assert.deepEqual(phoneModels(rows, new Map([["a1", 2], ["b1", 9]]), known), [{ name: "iPhone 15 Pro", products: [1] }, { name: "Galaxy A15", products: [0] }, { name: "Galaxy A16", products: [0] }]);
  assert.deepEqual(phoneModels(rows, new Map(), known).map(row => row.name), ["Galaxy A15", "Galaxy A16"], "without sales, the ones with more products and then by name");
  const glass = reference("d", { name: "Vidrio para iPhone 15", variants: [variant("d1", { compatibleModels: fits("iPhone 14") })] });
  assert.deepEqual(phoneModels([rows[1]!, glass], new Map([["d1", 1]]), known), [{ name: "iPhone 14", products: [1] }, { name: "iPhone 15", products: [1] }], "«iPhone 15» does not bring the case of the «iPhone 15 Pro»");
  assert.deepEqual(phoneModels([rows[1]!], new Map([["b1", 9]]), known), [], "without compatibilities there is no list");
});

test("compatibility: `template` stays as one that the page before M-1 shows, and a store without the new template answers as before", () => {
  const view = storeView(catalog(), url) as Record<string, any>;
  assert.equal(view.template, "GRID"); assert.deepEqual(view.design, { template: "TECNOLOGICA", version: 3, colors: { ...DEFAULT_BRAND.colors, brandFill: buttonOf("#2F6BFF").fill, onBrand: "#FFFFFF", accentFill: "#C8FF2E", onAccent: "#070B18" }, identity: DEFAULT_BRAND.identity });
  for (const answer of [storeView(catalog({ designTemplate: null, brand: DEFAULT_BRAND as never }), url), storePage(catalog({ designTemplate: null }), [reference("1")], DAY, url, data)]) assert.ok(!("design" in answer) && !("brand" in answer) && !("designTemplate" in answer));
});
