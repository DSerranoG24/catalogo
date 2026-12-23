import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { privatePanelFixture } from "./private-panel-browser-fixture.mjs";
import { PHOTO_NOTICE } from "../lib/inventory-quick-ui.mjs";

// Inventario v2 (I-3, docs/inventory-v2-contract.md section 9.3): real Chromium and Next proxy against a simulated API with
// the rules of the I-2 API (section 9.2) and the published movements route. Covers the empty and loaded list, the search by
// model and by barcode reader (Enter), filters, the ficha and its tabs, a new reference and variant, grouping with a
// compatibility conflict, the bulk price with its version conflict, I-8b quick creation with variants, «Agregar variantes» and the
// bulk edit of cost and minimum (section 9.11), categories, stock in and count, a lost reply, mobile
// at 375 px and widths of 1024, 1280 and 1440 px, and I-9 «Lista de variantes» (section 9.14) at 1440 and 375 px. Optional screenshots: INVENTORY_SCREENSHOTS=<folder outside the repo>.
const checks = [], mutations = [], unknown = [];
const PAGE = 3; // the API pages by 24; a small page exercises «Siguiente»
let empty = true, dropNext = null, summaryDown = false;
class Fail extends Error { constructor(status, code, details = {}) { super(code); this.status = status; this.code = code; this.details = details; } }
const now = () => new Date().toISOString();
let sequence = 0; // creation order of the simulated rows (several share a millisecond)
const FROM = "ÁÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇáàâäãéèêëíìîïóòôöõúùûüñç", TO = "AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc";
const normalize = value => [...String(value ?? "")].map(c => { const i = FROM.indexOf(c); return i < 0 ? c : TO[i]; }).join("").toLowerCase().replace(/[^a-z0-9]+/g, "");

// ---- Simulated data ----
const categories = [], products = [], items = [], movements = [], receipts = new Map(), compat = [], writeOffs = [];
const models = [{ id: randomUUID(), name: "iPhone 13 Pro", alias: "iphone13pro", brand: "Apple" }, { id: randomUUID(), name: "iPhone 14", alias: "iphone14", brand: "Apple" }];
// I-10 (contract 9.15): «También sirve para». The history of each variant, newest first.
const compatEvents = [];
const activeCompat = v => compat.filter(c => c.itemId === v.id && ["PENDING", "VERIFIED"].includes(c.status)).map(c => models.find(x => x.id === c.modelId));
// What the API sends of them: an old PENDING one is «sin confirmar» in the panel.
const compatView = v => compat.filter(c => c.itemId === v.id && ["PENDING", "VERIFIED"].includes(c.status)).map(c => { const x = models.find(mm => mm.id === c.modelId); return { modelId: x.id, name: x.name, brand: x.brand, pending: c.status === "PENDING" }; });
const modelMatches = (model, q) => { const compact = normalize(q), words = q.split(/\s+/).map(normalize).filter(Boolean); const keys = [model.name, model.alias, `${model.brand} ${model.name}`].map(normalize);
  return Boolean(compact) && (keys.some(k => k.includes(compact)) || (words.length > 1 && keys.some(k => words.every(w => k.includes(w))))); };
const product = (name, extra = {}) => { const p = { id: randomUUID(), name, kind: "QUANTITY", status: "ACTIVE", archivedAt: null, version: 1, brand: null, description: null, categoryId: null, primaryImageId: null, createdAt: now(), ...extra }; products.push(p); return p; };
const item = (p, sku, { attributes = [], price = null, cost = null, stock = 0, minimumStock = 0, condition = "NEW", barcode = null, name } = {}) => {
  const v = { id: randomUUID(), productId: p.id, name: name ?? (attributes.length ? `${p.name} · ${attributes.map(a => a.value).join(" · ")}` : p.name), sku: sku.toUpperCase(), barcode, attributes, condition, warrantyDays: 0,
    stock, damagedStock: 0, atSupplierStock: 0, minimumStock, dataVersion: 1, stockVersion: 1, price, cost, termsVersion: price === null ? null : 1, createdAt: now(), sequence: ++sequence };
  items.push(v); return v;
};
const forro = product("Forro iPhone 13 Pro", { brand: "Genérico" });
const d = value => [{ name: "Diseño", value }];
const tr = item(forro, "FIP13P-TR", { attributes: d("Transparente"), price: "25000", cost: "12000", stock: 12, minimumStock: 3 });
const mn = item(forro, "FIP13P-MN", { attributes: d("Mármol negro"), price: "35000", cost: "17000", stock: 2, minimumStock: 3, barcode: "7701234567890" });
const sa = item(forro, "FIP13P-SA", { attributes: d("Silicona azul"), price: "30000", cost: "14500", stock: 0, minimumStock: 3 });
item(forro, "FIP13P-MS", { attributes: d("MagSafe"), price: "45000", cost: "22000", stock: 6, minimumStock: 3 });
const cargador = product("Cargador 20 W USB-C");
const crg = item(cargador, "CRG-20W", { price: "45000", cost: "25000", stock: 2, minimumStock: 5 });
const rojoP = product("Forro 13 Pro rojo"), verdeP = product("Forro 13 Pro verde"), usadoP = product("Samsung A54 usado");
const rojo = item(rojoP, "LOOSE-RO", { price: "28000", cost: "13000", stock: 3 }), verde = item(verdeP, "LOOSE-VE", { stock: 1 });
item(usadoP, "SAM-A54-U", { price: "1150000", cost: "900000", stock: 1, condition: "USED" });
compat.push({ itemId: tr.id, modelId: models[0].id, status: "VERIFIED" }, { itemId: mn.id, modelId: models[0].id, status: "VERIFIED" }, { itemId: verde.id, modelId: models[1].id, status: "PENDING" }, { itemId: rojo.id, modelId: models[1].id, status: "REJECTED" });

const visible = () => empty ? [] : products;
const variantsOf = p => items.filter(v => v.productId === p.id).sort((a, b) => a.sequence - b.sequence);
const keyOf = v => { const p = products.find(x => x.id === v.productId); return `|${[v.name, v.sku, v.barcode, ...v.attributes.map(a => a.value), p.name, p.brand,
  ...compat.filter(c => c.itemId === v.id && ["PENDING", "VERIFIED"].includes(c.status)).flatMap(c => { const m = models.find(x => x.id === c.modelId); return [m.name, m.alias]; })].map(normalize).filter(Boolean).join("|")}|`; };
// I-10: with two words or more, also the brand and a compatible model («Samsung A37»), as the API.
const matches = (v, q) => { const compact = normalize(q), words = q.split(/\s+/).map(normalize).filter(Boolean); const key = keyOf(v); return key.includes(compact) || (words.length > 1 && words.every(w => key.includes(w)))
  || (words.length > 1 && activeCompat(v).some(m => [m.name, m.alias].filter(Boolean).some(label => words.every(w => `${normalize(m.brand)}|${normalize(label)}`.includes(w))))); };
// I-8a (contract 9.12): general photos per product (the first is the main one) and photos per variant. A variant shows its own photos or,
// without them, the general ones; the card shows the main general photo or that of the first variant with a photo.
const generalPhotos = new Map(), ownPhotos = new Map();
const swatch = color => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="${color}"/></svg>`)}`;
const COLORS = ["#7F56D9", "#12B76A", "#F79009", "#2E90FA", "#EE46BC", "#667085", "#F04438", "#15B79E", "#6172F3", "#FDB022"];
let photoSequence = 0;
const newPhoto = () => { const n = photoSequence++; return { id: randomUUID(), imageUrl: swatch(COLORS[n % COLORS.length]), alt: null }; };
const generalOf = p => generalPhotos.get(p.id) ?? [], ownOf = v => ownPhotos.get(v.id) ?? [];
const shownOf = (p, v) => ownOf(v).length ? ownOf(v) : generalOf(p);
/** What the variants show if `change` is applied: the counts of the API's impact. */
const photoImpact = (p, change) => {
  const before = variantsOf(p).map(v => [v, shownOf(p, v).length > 0]);
  const saved = [new Map(generalPhotos), new Map(ownPhotos)]; change();
  const after = variantsOf(p).map(v => [v, shownOf(p, v).length > 0]);
  generalPhotos.clear(); ownPhotos.clear(); for (const [k, x] of saved[0]) generalPhotos.set(k, x); for (const [k, x] of saved[1]) ownPhotos.set(k, x);
  const lost = before.filter(([, had], i) => had && !after[i][1]).map(([v]) => v), inStore = v => v.price !== null;
  return { variantsWithoutPhoto: lost.length, variantsLeavingStore: lost.filter(inStore).length,
    referenceLeavesStore: before.some(([v, had]) => had && inStore(v)) && !after.some(([v, has]) => has && inStore(v)) };
};
const view = p => {
  const variants = variantsOf(p).map(v => ({ id: v.id, productId: v.productId, name: v.name, sku: v.sku, barcode: v.barcode, attributes: v.attributes, condition: v.condition, warrantyDays: v.warrantyDays,
    stock: v.stock, damagedStock: v.damagedStock, atSupplierStock: v.atSupplierStock, minimumStock: v.minimumStock, dataVersion: v.dataVersion, stockVersion: v.stockVersion, price: v.price, cost: v.cost, termsVersion: v.termsVersion, imageUrl: shownOf(p, v)[0]?.imageUrl ?? null,
    photoSource: ownOf(v).length ? "VARIANT" : generalOf(p).length ? "GENERAL" : "NONE",
    compatibleModels: compatView(v) }));
  const prices = variants.map(v => v.price).filter(Boolean).map(BigInt).sort((a, b) => (a < b ? -1 : 1));
  const category = categories.find(c => c.id === p.categoryId);
  return { id: p.id, name: p.name, kind: p.kind, status: p.status, archivedAt: p.archivedAt, version: p.version, brand: p.brand, description: p.description,
    category: category ? { id: category.id, name: category.name } : null, primaryImage: generalOf(p)[0] ? { id: generalOf(p)[0].id, imageUrl: generalOf(p)[0].imageUrl } : null,
    images: generalOf(p).map((photo, position) => ({ ...photo, position, isPrimary: position === 0 })),
    cardImage: (() => { const g = generalOf(p)[0], v = variantsOf(p).find(x => ownOf(x).length); return g ? { ...g, source: "GENERAL" } : v ? { ...ownOf(v)[0], source: "VARIANT" } : null; })(),
    summary: { variantCount: variants.length, stock: variants.reduce((t, v) => t + v.stock, 0), damagedStock: variants.reduce((t, v) => t + v.damagedStock, 0), atSupplierStock: variants.reduce((t, v) => t + v.atSupplierStock, 0), minPrice: prices[0]?.toString() ?? null, maxPrice: prices.at(-1)?.toString() ?? null, withoutPrice: variants.filter(v => !v.price).length }, variants };
};
const categoryView = c => ({ id: c.id, name: c.name, icon: null, position: c.position, version: c.version, productCount: products.filter(p => p.categoryId === c.id).length });
const writeOnce = (body, work) => {
  const prior = receipts.get(body.operationId);
  const hash = JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== "requestId" && k !== "operationId")));
  if (prior) { if (prior.hash !== hash) throw new Fail(409, "IDEMPOTENCY_CONFLICT"); return { status: 200, body: { result: { result: prior.result, idempotent: true } } }; }
  const result = work(); receipts.set(body.operationId, { hash, result }); return { status: 200, body: { result: { result, idempotent: false } } };
};
const owned = id => { const v = items.find(x => x.id === id); if (!v) throw new Fail(404, "VARIANT_NOT_FOUND"); return v; };
const ownedProduct = id => { const p = products.find(x => x.id === id); if (!p || empty) throw new Fail(404, "PRODUCT_NOT_FOUND"); return p; };
const free = (sku, barcode, except) => {
  if (items.some(v => v.sku === sku.toUpperCase() && v.id !== except)) throw new Fail(409, "SKU_TAKEN");
  if (barcode && items.some(v => v.barcode === barcode && v.id !== except)) throw new Fail(409, "BARCODE_TAKEN");
};
const newVariant = (p, body) => { free(body.sku, body.barcode); return item(p, body.sku, { attributes: body.attributes ?? [], price: body.price ?? null, cost: body.cost ?? null, minimumStock: body.minimumStock ?? 0, condition: body.condition ?? "NEW", barcode: body.barcode ?? null }); };

// I-8b (contract 9.11): quick creation with the rules of the API: all or nothing, SKU unique per account, «Alta inicial» per row.
const quickKey = attributes => attributes.map(a => a.value.toLowerCase()).join("|");
const quickCheck = (kind, rows, existing) => {
  if (rows.length > 100) throw new Fail(400, "VARIANT_LIMIT", { max: 100 }); // I-9: 100 per operation
  if (rows.some(r => (r.initialStock > 0 && kind !== "QUANTITY") || (r.minimumStock > 0 && kind === "SERVICE"))) throw new Fail(400, "STOCK_NOT_ALLOWED");
  // I-8c: the API refuses initial stock without cost.
  if (kind === "QUANTITY" && rows.some(r => r.initialStock > 0 && r.cost == null)) throw new Fail(400, "COST_REQUIRED");
  const names = rows.map(r => quickKey(r.attributes));
  if (new Set(names).size !== names.length || names.some(n => existing.includes(n))) throw new Fail(400, "VARIANT_REPEATED");
  const skus = rows.map(r => r.sku.toUpperCase()), repeated = skus.filter((s, i) => skus.indexOf(s) !== i);
  if (repeated.length) throw new Fail(400, "SKU_REPEATED", { skus: [...new Set(repeated)] });
  const taken = skus.filter(s => items.some(v => v.sku === s));
  if (taken.length) throw new Fail(409, "SKU_TAKEN", { skus: taken });
};
const insertQuick = (p, rows) => {
  const variantIds = [], entries = []; let stock = 0, value = 0n, withoutCost = 0;
  for (const r of rows) {
    const v = item(p, r.sku, { attributes: r.attributes, price: r.price ?? null, cost: r.cost ?? null, minimumStock: r.minimumStock ?? 0, condition: r.condition ?? "NEW", barcode: r.barcode ?? null });
    v.warrantyDays = r.warrantyDays ?? 0; variantIds.push(v.id);
    if (r.initialStock > 0) {
      movements.unshift({ id: randomUUID(), itemId: v.id, key: randomUUID(), type: "IN", bucket: "AVAILABLE", transferId: null, lossTotal: null, quantity: r.initialStock, previousStock: 0, resultingStock: r.initialStock, reason: "Alta inicial", createdAt: now() });
      v.stock = r.initialStock; v.stockVersion++;
      entries.push({ variantId: v.id, sku: v.sku, quantity: r.initialStock, unitCost: v.cost });
      stock += r.initialStock; if (v.cost) value += BigInt(v.cost) * BigInt(r.initialStock); else withoutCost++;
    }
  }
  return { variantIds, entries, totals: { variants: rows.length, stock, valueAtCost: value.toString(), entriesWithoutCost: withoutCost } };
};
// I-10b (contract 9.16): the models of the rows and of all of them, in the same operation; names compared without capitals nor accents.
const foldDevice = text => text.normalize("NFD").replace(/\p{Mn}/gu, "").trim().replace(/\s+/g, " ").toLowerCase();
const quickModels = body => {
  if (!body.compatibleModelsForAll && !body.variants.some(r => r.compatibleModels)) return null;
  const createdModels = [], planned = [...models];
  const perRow = body.variants.map(r => [...new Set([...(r.compatibleModels ?? []), ...(body.compatibleModelsForAll ?? [])].map(input => {
    const known = input.modelId ? planned.find(m => m.id === input.modelId) : planned.find(m => foldDevice(m.brand) === foldDevice(input.brandName) && [m.name, m.alias].filter(Boolean).some(n => foldDevice(n) === foldDevice(input.modelName)));
    if (known) return known;
    if (input.modelId) throw new Fail(404, "MODEL_NOT_FOUND", { modelIds: [input.modelId] });
    const model = { id: randomUUID(), name: input.modelName, alias: "", brand: input.brandName }; planned.push(model); createdModels.push(model); return model;
  }))]);
  return { perRow, createdModels };
};
const addQuickModels = (plan, variantIds) => {
  if (!plan) return {};
  models.push(...plan.createdModels); let added = 0;
  variantIds.forEach((itemId, at) => plan.perRow[at].forEach(m => { compat.push({ itemId, modelId: m.id, status: "VERIFIED" }); compatEvents.push({ itemId, id: randomUUID(), occurredAt: now(), action: "ADDED", model: m.name }); added++; }));
  return { compatibilities: { added, models: new Set(plan.perRow.flat()).size, createdModels: plan.createdModels.map(m => ({ modelId: m.id, name: m.name, brand: m.brand })), createdBrands: [] } };
};
const resolveNames = names => names.map(name => {
  const words = name.trim().split(/\s+/), model = models.find(m => [m.name, m.alias].filter(Boolean).some(n => [n, `${m.brand} ${n}`].some(full => foldDevice(full) === foldDevice(name))));
  return { name, model: model ? { modelId: model.id, name: model.name, brand: model.brand } : null, proposal: { brand: words.length > 1 ? words[0] : "", model: words.length > 1 ? words.slice(1).join(" ") : words[0], brandExists: false } };
});
const skuWords = text => [...text].map(c => { const i = FROM.indexOf(c); return i < 0 ? c : TO[i]; }).join("").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
const skuCode = (words, first, rest, max) => words.map((w, i) => /\d/.test(w) ? w.slice(0, 5) : w.slice(0, i ? rest : first)).join("").slice(0, max);
const suggestSkus = body => {
  const taken = new Set(items.map(v => v.sku)), used = new Set();
  return body.rows.map(r => {
    if (r.sku) { const s = r.sku.toUpperCase(), reason = used.has(s) ? "REPEATED" : taken.has(s) ? "TAKEN" : null; used.add(s); return { sku: r.sku, generated: false, available: !reason, reason }; }
    const base = [skuCode(skuWords(body.name), 3, 2, 12), ...r.attributes.map(a => { const w = skuWords(a.value); return w.length === 1 ? skuCode(w, 4, 4, 6) : skuCode(w, 3, 1, 6); })].join("-");
    let s = base, n = 1; while (taken.has(s) || used.has(s)) s = `${base}-${++n}`;
    used.add(s); return { sku: s, generated: true, available: true, reason: null };
  });
};

function mutate(method, url, body) {
  const p = url.pathname;
  let m;
  // I-10: one model to 1..100 variants (VERIFIED), one operation; or taken out of one variant (WITHDRAWN).
  if (p === "/api/inventory/compatibilities" && method === "POST") {
    if (body.itemIds.length > 100) throw new Fail(400, "COMPATIBILITY_LIMIT", { max: 100 });
    return writeOnce(body, () => {
      const variants = body.itemIds.map(owned);
      let model = body.model.modelId ? models.find(x => x.id === body.model.modelId) : models.find(x => normalize(x.brand) === normalize(body.model.brandName) && normalize(x.name) === normalize(body.model.modelName));
      // I-14: as the API, from the ficha a variant with 30 models refuses one more and nothing is written.
      const full = body.skipOverLimit ? [] : variants.filter(v => { const has = activeCompat(v); return has.length >= 30 && !has.some(x => x.id === model?.id); });
      if (full.length) throw new Fail(409, "VARIANT_MODELS_FULL", { max: 30, itemIds: full.map(v => v.id) });
      const created = { brand: false, model: false };
      if (!model) { created.brand = !models.some(x => normalize(x.brand) === normalize(body.model.brandName)); model = { id: randomUUID(), name: body.model.modelName, alias: "", brand: body.model.brandName }; models.push(model); created.model = true; }
      let added = 0, alreadyThere = 0;
      for (const v of variants) {
        const row = compat.find(c => c.itemId === v.id && c.modelId === model.id);
        if (row?.status === "VERIFIED") { alreadyThere++; continue; }
        if (row) row.status = "VERIFIED"; else compat.push({ itemId: v.id, modelId: model.id, status: "VERIFIED" });
        compatEvents.push({ itemId: v.id, id: randomUUID(), occurredAt: now(), action: "ADDED", model: model.name }); added++;
      }
      return { model: { modelId: model.id, name: model.name, brand: model.brand }, created, added, alreadyThere, variants: variants.map(v => ({ id: v.id, compatibleModels: compatView(v) })) };
    });
  }
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/compatibilities\/remove$/)) && method === "POST") {
    return writeOnce(body, () => {
      const v = owned(m[1]), row = compat.find(c => c.itemId === v.id && c.modelId === body.modelId);
      if (!row) throw new Fail(404, "COMPATIBILITY_NOT_FOUND");
      const removed = ["PENDING", "VERIFIED"].includes(row.status);
      if (removed) { row.status = "WITHDRAWN"; compatEvents.push({ itemId: v.id, id: randomUUID(), occurredAt: now(), action: "REMOVED", model: models.find(x => x.id === row.modelId).name }); }
      return { removed, variant: { id: v.id, compatibleModels: compatView(v) } };
    });
  }
  // I-8a: photos.
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/images$/)) && method === "POST") {
    assert.ok(body.image && body.operationId, "multipart with the file and its operation");
    const fields = Object.fromEntries(Object.entries(body).filter(([key]) => key !== "image"));
    return writeOnce(fields, () => { const x = ownedProduct(m[1]); if (generalOf(x).length >= 8) throw new Fail(409, "IMAGE_LIMIT"); const photo = newPhoto(); generalPhotos.set(x.id, [...generalOf(x), photo]); x.version++; return { product: view(x), imageId: photo.id }; });
  }
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/images\/order$/)) && method === "PUT") return writeOnce(body, () => {
    const x = ownedProduct(m[1]), list = generalOf(x);
    if (body.imageIds.length !== list.length || !list.every(photo => body.imageIds.includes(photo.id))) throw new Fail(409, "IMAGE_LIST_CHANGED");
    generalPhotos.set(x.id, body.imageIds.map(id => list.find(photo => photo.id === id))); x.version++; return { product: view(x) };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/images\/([^/]+)\/primary$/)) && method === "POST") return writeOnce(body, () => {
    const x = ownedProduct(m[1]), list = generalOf(x), photo = list.find(y => y.id === m[2]); if (!photo) throw new Fail(404, "IMAGE_NOT_FOUND");
    generalPhotos.set(x.id, [photo, ...list.filter(y => y !== photo)]); x.version++; return { product: view(x) };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/images\/([^/]+)\/delete$/)) && method === "POST") return writeOnce(body, () => {
    const x = ownedProduct(m[1]), id = m[2]; if (!generalOf(x).some(y => y.id === id)) throw new Fail(404, "IMAGE_NOT_FOUND");
    const change = () => generalPhotos.set(x.id, generalOf(x).filter(y => y.id !== id)), impact = photoImpact(x, change); change(); x.version++; return { product: view(x), impact };
  });
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/images\/([^/]+)\/(delete|promote)$/)) && method === "POST") return writeOnce(body, () => {
    const v = owned(m[1]), x = products.find(y => y.id === v.productId), photo = ownOf(v).find(y => y.id === m[2]); if (!photo) throw new Fail(404, "IMAGE_NOT_FOUND");
    // «Usar para todas» moves the photo to the end of the general ones, with the same file.
    if (m[3] === "promote") { if (generalOf(x).length >= 8) throw new Fail(409, "IMAGE_LIMIT"); const general = { ...photo, id: randomUUID() }; generalPhotos.set(x.id, [...generalOf(x), general]); ownPhotos.set(v.id, ownOf(v).filter(y => y !== photo)); x.version++; return { product: view(x), imageId: general.id }; }
    const change = () => ownPhotos.set(v.id, ownOf(v).filter(y => y !== photo)), impact = photoImpact(x, change); change(); x.version++; return { product: view(x), impact };
  });
  if ((m = p.match(/^\/api\/inventory\/items\/([^/]+)\/images$/)) && method === "POST") {
    assert.ok(body.image, "the published route: multipart with the file");
    const v = owned(m[1]), photo = newPhoto(); ownPhotos.set(v.id, [...ownOf(v), photo]); return { status: 201, body: { success: true, result: { id: photo.id } } };
  }
  if (method === "POST" && p === "/api/inventory/categories") return writeOnce(body, () => {
    if (categories.some(c => c.name.trim().toLowerCase() === body.name.trim().toLowerCase())) throw new Fail(409, "CATEGORY_NAME_TAKEN");
    const c = { id: randomUUID(), name: body.name, position: categories.length, version: 1 }; categories.push(c); return { category: categoryView(c) };
  });
  if (method === "PUT" && p === "/api/inventory/categories/order") return writeOnce(body, () => {
    if (body.ids.length !== categories.length) throw new Fail(409, "CATEGORY_LIST_CHANGED");
    body.ids.forEach((id, index) => { const c = categories.find(x => x.id === id); if (c.position !== index) { c.position = index; c.version++; } });
    categories.sort((a, b) => a.position - b.position); return { categories: categories.map(categoryView) };
  });
  if ((m = p.match(/^\/api\/inventory\/categories\/([^/]+)$/)) && method === "PATCH") return writeOnce(body, () => {
    const c = categories.find(x => x.id === m[1]); if (c.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    c.name = body.name; c.version++; return { category: categoryView(c) };
  });
  if ((m = p.match(/^\/api\/inventory\/categories\/([^/]+)\/delete$/)) && method === "POST") return writeOnce(body, () => {
    const c = categories.find(x => x.id === m[1]); const count = products.filter(x => x.categoryId === c.id).length;
    if (count) throw new Fail(409, "CATEGORY_IN_USE", { productCount: count });
    categories.splice(categories.indexOf(c), 1); return { deleted: { id: c.id } };
  });
  if (method === "POST" && p === "/api/inventory/device-models/resolve") return { status: 200, body: { result: { rows: resolveNames(body.names) } } };
  if (method === "POST" && p === "/api/inventory/skus/suggest") return { status: 200, body: { result: { rows: suggestSkus(body) } } };
  if (method === "POST" && p === "/api/inventory/products/quick") return writeOnce(body, () => {
    if (body.product.categoryId && !categories.some(c => c.id === body.product.categoryId)) throw new Fail(404, "CATEGORY_NOT_FOUND");
    quickCheck(body.product.kind, body.variants, []); const plan = quickModels(body);
    const created = product(body.product.name, { kind: body.product.kind, brand: body.product.brand, description: body.product.description, categoryId: body.product.categoryId });
    const result = insertQuick(created, body.variants), added = addQuickModels(plan, result.variantIds); return { product: view(created), ...result, ...added };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/variants\/bulk$/)) && method === "POST") return writeOnce(body, () => {
    const target = ownedProduct(m[1]); if (target.status === "ARCHIVED") throw new Fail(409, "PRODUCT_ARCHIVED");
    quickCheck(target.kind, body.variants, variantsOf(target).map(v => quickKey(v.attributes))); const plan = quickModels(body);
    const result = insertQuick(target, body.variants), added = addQuickModels(plan, result.variantIds); target.version++; return { product: view(target), ...result, ...added };
  });
  if (method === "POST" && p === "/api/inventory/products") return writeOnce(body, () => {
    // I-3 sends no kind for a product by quantity; I-7 sends kind SERVICE for a service.
    assert.ok(!("kind" in body) || body.kind === "SERVICE", "kind only for a service");
    if (body.categoryId && !categories.some(c => c.id === body.categoryId)) throw new Fail(404, "CATEGORY_NOT_FOUND");
    free(body.variant.sku, body.variant.barcode);
    const created = product(body.name, { brand: body.brand ?? null, categoryId: body.categoryId ?? null, ...(body.kind ? { kind: body.kind } : {}) });
    const v = newVariant(created, body.variant); return { product: view(created), variantId: v.id };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)$/)) && method === "PATCH") return writeOnce(body, () => {
    const target = ownedProduct(m[1]); if (target.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    for (const k of ["name", "brand", "description", "categoryId"]) if (k in body) target[k] = body[k];
    if ("name" in body) for (const v of variantsOf(target)) if (v.attributes.length) { v.name = `${target.name} · ${v.attributes.map(a => a.value).join(" · ")}`; v.dataVersion++; }
    target.version++; return { product: view(target) };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/variants$/)) && method === "POST") return writeOnce(body, () => {
    const target = ownedProduct(m[1]); const v = newVariant(target, body.variant); target.version++; return { product: view(target), variantId: v.id };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/archive$/)) && method === "POST") return writeOnce(body, () => {
    const target = ownedProduct(m[1]); const stock = variantsOf(target).reduce((t, v) => t + v.stock, 0);
    if (stock > 0) throw new Fail(409, "PRODUCT_HAS_STOCK", { stock });
    Object.assign(target, { status: "ARCHIVED", archivedAt: now(), version: target.version + 1 }); return { product: view(target) };
  });
  if ((m = p.match(/^\/api\/inventory\/products\/([^/]+)\/group$/)) && method === "POST") return writeOnce(body, () => {
    const target = ownedProduct(m[1]); if (target.version !== body.expectedVersion) throw new Fail(409, "VERSION_CONFLICT");
    const archived = [];
    for (const entry of body.variants) {
      const v = owned(entry.itemId); if (v.dataVersion !== entry.expectedDataVersion) throw new Fail(409, "VERSION_CONFLICT", { itemIds: [v.id] });
      const source = products.find(x => x.id === v.productId); v.productId = target.id;
      if (entry.attributes) { v.attributes = entry.attributes; v.name = `${target.name} · ${entry.attributes.map(a => a.value).join(" · ")}`; v.dataVersion++; }
      if (!variantsOf(source).length) { Object.assign(source, { status: "ARCHIVED", archivedAt: now() }); archived.push(source.id); }
    }
    target.version++;
    const members = variantsOf(target), conflicts = [];
    let copied = 0;
    for (const modelId of new Set(compat.filter(c => members.some(v => v.id === c.itemId) && ["PENDING", "VERIFIED"].includes(c.status)).map(c => c.modelId))) {
      const source = compat.find(c => c.modelId === modelId && members.some(v => v.id === c.itemId) && ["PENDING", "VERIFIED"].includes(c.status));
      for (const v of members) {
        const own = compat.find(c => c.itemId === v.id && c.modelId === modelId);
        if (!own) { compat.push({ itemId: v.id, modelId, status: source.status }); copied++; }
        else if (["REJECTED", "WITHDRAWN"].includes(own.status)) conflicts.push({ itemId: v.id, modelId, reason: own.status, sourceCompatibilityId: randomUUID() });
      }
    }
    return { product: view(target), moved: body.variants.map(v => v.itemId), archivedProducts: archived, compatibilities: { copied, conflicts } };
  });
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)$/)) && method === "PATCH") return writeOnce(body, () => {
    const v = owned(m[1]); if (v.dataVersion !== body.expectedDataVersion) throw new Fail(409, "VERSION_CONFLICT");
    if (body.terms && body.terms.expectedVersion !== v.termsVersion) throw new Fail(409, "TERMS_VERSION_CONFLICT");
    if (body.sku || body.barcode) free(body.sku ?? v.sku, body.barcode, v.id);
    const p2 = products.find(x => x.id === v.productId);
    for (const k of ["sku", "barcode", "condition", "minimumStock", "warrantyDays"]) if (k in body) v[k] = k === "sku" ? body.sku.toUpperCase() : body[k];
    if ("attributes" in body) { v.attributes = body.attributes; v.name = body.attributes.length ? `${p2.name} · ${body.attributes.map(a => a.value).join(" · ")}` : p2.name; }
    v.dataVersion++;
    if (body.terms) { v.price = body.terms.price; v.cost = body.terms.cost; v.termsVersion = (v.termsVersion ?? 0) + 1; }
    return { variant: view(p2).variants.find(x => x.id === v.id) };
  });
  if (method === "POST" && p === "/api/inventory/prices") return writeOnce(body, () => {
    const list = body.items.map(entry => ({ entry, v: owned(entry.itemId) }));
    const stale = list.filter(({ entry, v }) => v.termsVersion !== entry.expectedTermsVersion).map(({ v }) => v.id).sort();
    if (stale.length) throw new Fail(409, "PRICE_VERSION_CONFLICT", { itemIds: stale });
    // I-8b: cost and minimum stock too; the minimum checks the data version of each variant.
    if ("minimumStock" in body) { const staleData = list.filter(({ entry, v }) => v.dataVersion !== entry.expectedDataVersion).map(({ v }) => v.id).sort(); if (staleData.length) throw new Fail(409, "VERSION_CONFLICT", { itemIds: staleData }); }
    if ("cost" in body && !body.change && list.some(({ v }) => v.price === null)) throw new Fail(409, "COST_NEEDS_PRICE", { itemIds: list.filter(({ v }) => v.price === null).map(({ v }) => v.id) });
    const next = list.map(({ v }) => {
      const current = v.price === null ? null : BigInt(v.price), c = body.change;
      if (!c) return current;
      if (c.mode !== "SET" && current === null) throw new Fail(409, "PRICE_REQUIRED", { itemIds: [v.id] });
      if (c.mode === "SET") return BigInt(c.price);
      if (c.mode === "ADD") return current + BigInt(c.amount);
      const [w, f = ""] = c.percent.replace(/^-/, "").split("."), bp = BigInt(`${w}${f.padEnd(2, "0")}`) * (c.percent.startsWith("-") ? -1n : 1n);
      const s = current * (10000n + bp), q = s / 10000n; return s % 10000n * 2n >= 10000n ? q + 1n : q;
    });
    const results = list.map(({ v }, i) => {
      const previous = v.price, previousCost = v.cost, price = next[i] === null ? null : next[i].toString(), cost = "cost" in body ? body.cost : v.cost;
      const terms = previous !== price || previousCost !== cost;
      if (terms) { v.price = price; v.cost = cost; v.termsVersion = (v.termsVersion ?? 0) + 1; }
      const minimum = "minimumStock" in body && v.minimumStock !== body.minimumStock;
      if (minimum) { v.minimumStock = body.minimumStock; v.dataVersion++; }
      return { itemId: v.id, previousPrice: previous, price: v.price, previousCost, cost: v.cost, minimumStock: v.minimumStock, termsVersion: v.termsVersion, dataVersion: v.dataVersion, changed: terms || minimum }; });
    return { items: results, changed: results.filter(r => r.changed).length };
  });
  // I-4: one action on the buckets (contract 4), with the rules of the API.
  if ((m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/buckets$/)) && method === "POST") return writeOnce(body, () => {
    const v = owned(m[1]), rules = { DAMAGE: ["stock", "damagedStock"], REPAIR: ["damagedStock", "stock"], SEND_TO_SUPPLIER: ["damagedStock", "atSupplierStock"], RETURN_FROM_SUPPLIER: ["atSupplierStock", "stock"], SUPPLIER_WRITE_OFF: ["atSupplierStock", null], WRITE_OFF: ["damagedStock", null] };
    const bucketOf = { stock: "AVAILABLE", damagedStock: "DAMAGED", atSupplierStock: "AT_SUPPLIER" };
    assert.ok(body.reason.trim().length >= 3 && Number.isInteger(body.quantity) && body.quantity > 0);
    const [from, to] = rules[body.action];
    if (v[from] < body.quantity) throw new Fail(409, "INSUFFICIENT_BUCKET_STOCK", { bucket: bucketOf[from], available: v[from] });
    const transferId = to ? randomUUID() : null, created = [];
    const loss = to ? null : v.cost ? (BigInt(v.cost) * BigInt(body.quantity)).toString() : null;
    created.push({ id: randomUUID(), itemId: v.id, key: body.operationId, type: to ? "TRANSFER" : "OUT", bucket: bucketOf[from], transferId, lossTotal: loss, supplierName: body.supplierName ?? null, quantity: body.quantity, previousStock: v[from], resultingStock: v[from] - body.quantity, reason: body.reason, createdAt: now() });
    v[from] -= body.quantity;
    if (to) { created.push({ id: randomUUID(), itemId: v.id, key: `${body.operationId}:2`, type: "TRANSFER", bucket: bucketOf[to], transferId, lossTotal: null, supplierName: body.supplierName ?? null, quantity: body.quantity, previousStock: v[to], resultingStock: v[to] + body.quantity, reason: body.reason, createdAt: now() }); v[to] += body.quantity; }
    movements.unshift(...created.reverse()); v.stockVersion++;
    if (!to) writeOffs.push(loss);
    return { variant: view(products.find(x => x.id === v.productId)).variants.find(x => x.id === v.id), movements: created, loss: loss ? { unitCost: v.cost, total: loss } : null, writeOffWithoutCost: !to && !loss };
  });
  if ((m = p.match(/^\/api\/inventory\/items\/([^/]+)\/movements$/)) && method === "POST") {
    assert.deepEqual(Object.keys(body).sort(), ["key", "quantity", "reason", "type"], "the published movements route: strict body with key");
    const v = owned(m[1]);
    const prior = movements.find(x => x.itemId === v.id && x.key === body.key);
    if (prior) return { status: 200, body: { success: true, result: prior } };
    const next = body.type === "IN" ? v.stock + body.quantity : body.type === "OUT" ? v.stock - body.quantity : body.quantity;
    if (next < 0) return { status: 409, body: { message: "El movimiento excede las existencias o el límite permitido." } };
    const row = { id: randomUUID(), itemId: v.id, key: body.key, type: body.type, bucket: "AVAILABLE", transferId: null, lossTotal: null, quantity: body.quantity, previousStock: v.stock, resultingStock: next, reason: body.reason, createdAt: now() };
    movements.unshift(row); v.stock = next; v.stockVersion++;
    return { status: 200, body: { success: true, result: row } };
  }
  return null;
}
function read(url) {
  const p = url.pathname, q = url.searchParams;
  if (p === "/api/me") return { user: { email: "fixture@example.invalid", name: null, emailVerifiedAt: now(), hasLocalPassword: true } };
  { const ficha = p.match(/^\/api\/inventory\/variants\/([^/]+)\/suppliers$/); if (ficha) return { result: { itemId: ficha[1], suppliers: [] } }; } // «A quién le compro esto» (F2c-3): no purchases here
  if (p === "/api/catalogs") return { catalogs: [] };
  if (p === "/api/inventory/summary") {
    if (summaryDown) throw new Fail(404, "NOT_FOUND"); // an API published before I-3
    if ([...q.keys()].length) throw new Fail(400, "INVALID_INVENTORY_QUERY");
    const active = visible().filter(x => x.status === "ACTIVE"), vs = items.filter(v => active.some(x => x.id === v.productId));
    return { result: { products: active.length, variants: vs.length, valueAtCost: vs.reduce((t, v) => t + (v.cost ? BigInt(v.cost) * BigInt(v.stock) : 0n), 0n).toString(),
      valueAtPrice: vs.reduce((t, v) => t + (v.price ? BigInt(v.price) * BigInt(v.stock) : 0n), 0n).toString(), withoutCost: vs.filter(v => v.stock > 0 && !v.cost).length,
      withoutPrice: vs.filter(v => v.stock > 0 && !v.price).length,
      damagedUnits: vs.reduce((t, v) => t + v.damagedStock, 0), damagedValueAtCost: vs.reduce((t, v) => t + (v.cost ? BigInt(v.cost) * BigInt(v.damagedStock) : 0n), 0n).toString(),
      atSupplierUnits: vs.reduce((t, v) => t + v.atSupplierStock, 0), lossesThisMonth: writeOffs.reduce((t, x) => t + (x ? BigInt(x) : 0n), 0n).toString(),
      writeOffsThisMonth: writeOffs.length, writeOffsWithoutCostThisMonth: writeOffs.filter(x => !x).length, lowStock: vs.filter(v => v.minimumStock > 0 && v.stock > 0 && v.stock <= v.minimumStock).length, outOfStock: vs.filter(v => v.stock === 0).length } };
  }
  if (p === "/api/suppliers") return { result: { items: [], page: 1, hasMore: false } }; // F2c-7: no registered supplier, so the name is typed
  if (p === "/api/inventory/categories") return { result: { categories: [...categories].sort((a, b) => a.position - b.position).map(categoryView) } };
  if (p === "/api/inventory/products") {
    if ([...q.keys()].some(k => !["q", "categoryId", "condition", "lowStock", "outOfStock", "damaged", "noPrice", "compatibleModelId", "status", "page", "kind"].includes(k))) throw new Fail(400, "INVALID_INVENTORY_QUERY");
    const term = q.get("q") ?? "", page = Number(q.get("page") ?? 1);
    let rows = visible().filter(x => x.status === "ACTIVE").filter(x => {
      const vs = variantsOf(x).filter(v => (!term || matches(v, term)) && (!q.get("condition") || v.condition === q.get("condition")) && (!q.get("lowStock") || (v.minimumStock > 0 && v.stock > 0 && v.stock <= v.minimumStock))
        && (!q.get("outOfStock") || v.stock === 0) && (!q.get("damaged") || v.damagedStock > 0) && (!q.get("noPrice") || !v.price));
      return vs.length && (!q.get("kind") || x.kind === q.get("kind")) && (!q.get("categoryId") || (q.get("categoryId") === "none" ? !x.categoryId : x.categoryId === q.get("categoryId")));
    }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const slice = rows.slice((page - 1) * PAGE, page * PAGE);
    // I-10: «sirve para» on each variant the search found by a compatible model.
    const withMatches = x => { const shown = view(x); return term ? { ...shown, variants: shown.variants.map(v => ({ ...v, matchedModels: activeCompat(v).filter(model => modelMatches(model, term)).map(model => model.name) })) } : shown; };
    return { result: { products: slice.map(withMatches), page, pageSize: PAGE, hasMore: rows.length > page * PAGE } };
  }
  let m = p.match(/^\/api\/inventory\/products\/([^/]+)$/);
  if (m) { const x = ownedProduct(m[1]), members = variantsOf(x);
    const active = compat.filter(c => members.some(v => v.id === c.itemId) && ["PENDING", "VERIFIED"].includes(c.status));
    return { result: { product: view(x), compatibleModels: [...new Set(active.map(c => c.modelId))].map(id => ({ modelId: id, name: models.find(mm => mm.id === id).name, brand: "Apple", status: "VERIFIED", variantIds: active.filter(c => c.modelId === id).map(c => c.itemId) })) } }; }
  if (p === "/api/inventory/search") {
    const term = q.get("q"), sku = term.trim().toUpperCase();
    const hits = items.filter(v => !empty && products.find(x => x.id === v.productId).status === "ACTIVE" && (v.sku === sku || v.barcode === term.trim() || matches(v, term)));
    const exact = hits.find(v => v.sku === sku || v.barcode === term.trim());
    return { result: { exact: exact ? { productId: exact.productId, variantId: exact.id, matchedBy: exact.barcode === term.trim() ? "BARCODE" : "SKU" } : null, products: [...new Set(hits.map(v => v.productId))].map(id => ({ id })) } };
  }
  m = p.match(/^\/api\/inventory\/items\/([^/]+)\/movements$/);
  if (m) { const rows = movements.filter(x => x.itemId === m[1]); return { success: true, result: { movements: rows, total: rows.length, page: 1 } }; }
  if (p.match(/^\/api\/inventory\/items\/[^/]+\/images$/)) return { success: true, result: [] };
  // I-8a: photos of a variant and what deleting one does.
  m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/images$/);
  if (m) return { result: { images: ownOf(owned(m[1])).map((photo, position) => ({ ...photo, position, isPrimary: position === 0 })) } };
  m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/images\/([^/]+)\/impact$/);
  if (m) { const v = owned(m[1]), x = products.find(y => y.id === v.productId); return { result: { impact: photoImpact(x, () => ownPhotos.set(v.id, ownOf(v).filter(y => y.id !== m[2]))) } }; }
  m = p.match(/^\/api\/inventory\/products\/([^/]+)\/images\/([^/]+)\/impact$/);
  if (m) { const x = ownedProduct(m[1]); return { result: { impact: photoImpact(x, () => generalPhotos.set(x.id, generalOf(x).filter(y => y.id !== m[2]))) } }; }
  if (p === "/api/inventory/publications") return { success: true, result: [] };
  m = p.match(/^\/api\/inventory\/items\/([^/]+)\/compatibilities$/);
  if (m) return { success: true, source: { kind: "INVENTORY_ITEM", id: m[1] }, set: null, compatibilities: [], page: 1, pageSize: 25, hasMore: false };
  m = p.match(/^\/api\/device-models\/([^/]+)$/);
  if (m) { const model = models.find(x => x.id === m[1]); return { success: true, result: { id: model.id, name: model.name, version: 1, retiredAt: null, brandId: "b", brandName: "Apple", brandRetiredAt: null, manufacturerCode: null } }; }
  // I-10: «Agregar modelo» suggests the account's models by name or alias; «Crear» splits the brand off.
  if (p === "/api/inventory/device-models/suggest") {
    const term = q.get("q") ?? "", words = term.trim().split(/\s+/).filter(Boolean);
    const brands = [...new Set(models.map(model => model.brand))], brand = words.length > 1 ? brands.find(b => normalize(b) === normalize(words[0])) : undefined;
    return { result: { models: models.filter(model => modelMatches(model, term)).slice(0, 10).map(model => ({ modelId: model.id, name: model.name, brand: model.brand, alias: null })),
      proposal: { brand: words.length > 1 ? brand ?? words[0] : "", model: words.length > 1 ? words.slice(1).join(" ") : words.join(" "), brandExists: Boolean(brand) } } };
  }
  m = p.match(/^\/api\/inventory\/variants\/([^/]+)\/compatibilities\/history$/);
  if (m) { owned(m[1]); return { result: { items: compatEvents.filter(e => e.itemId === m[1]).map(e => ({ id: e.id, occurredAt: e.occurredAt, action: e.action, model: e.model })).reverse(), page: 1, pageSize: 25, hasMore: false } }; }
  if (p === "/api/expenses/scheduled/sync") return { success: true };
  return null;
}
async function api(req, res) {
  const url = new URL(req.url, "https://127.0.0.1:4339");
  const reply = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); res.end(JSON.stringify(body)); };
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks), raw = bytes.toString("utf8"), type = req.headers["content-type"] ?? "";
  try {
    if (req.method === "GET") { const result = read(url); if (!result) { unknown.push(`GET ${url.pathname}`); return reply({}, 404); } return reply(result); }
    const body = type.startsWith("multipart/") ? Object.fromEntries(await new Request("http://localhost", { method: "POST", headers: { "Content-Type": type }, body: bytes }).formData()) : raw ? JSON.parse(raw) : {};
    mutations.push({ method: req.method, path: url.pathname, body });
    const result = mutate(req.method, url, body);
    if (!result) { unknown.push(`${req.method} ${url.pathname}`); return reply({}, 404); }
    if (dropNext && url.pathname.endsWith(dropNext)) { dropNext = null; req.socket.destroy(); return; } // committed, reply lost
    return reply(result.body, result.status);
  } catch (error) {
    if (error instanceof Fail) return reply({ error: error.code, message: error.code, ...error.details }, error.status);
    throw error;
  }
}

try {
  await privatePanelFixture(api, async ({ command, evaluate, poll, fill }) => {
    const text = () => evaluate("document.body.innerText.replace(/\\s+/g,' ')");
    const waitFor = async (expression, label) => { try { await poll(() => evaluate(`Boolean(${expression})`)); } catch { throw new Error(`No se cumplió: ${label}\n--- pantalla ---\n${(await text()).slice(0, 2500)}`); } };
    const waitText = value => waitFor(`document.body.innerText.replace(/\\s+/g," ").includes(${JSON.stringify(value)})`, value);
    const click = async (expression, label) => { await waitFor(`(()=>{const b=${expression};return b&&!b.disabled&&b.getClientRects().length})()`, `botón ${label}`); await evaluate(`${expression}.click()`); };
    const button = (label, root = "document") => `[...${root}.querySelectorAll('button,a')].find(b=>b.textContent.replace(/\\s+/g," ").trim()===${JSON.stringify(label)}&&b.getClientRects().length)`;
    const setValue = async (selector, value) => evaluate(`(()=>{const i=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.getClientRects().length)??document.querySelector(${JSON.stringify(selector)});const proto=i.tagName==='TEXTAREA'?HTMLTextAreaElement:i.tagName==='SELECT'?HTMLSelectElement:HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype,'value').set.call(i,${JSON.stringify(value)});i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    const viewport = async width => { await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 }); await new Promise(r => setTimeout(r, 350)); };
    const shot = async name => { const folder = process.env.INVENTORY_SCREENSHOTS; if (!folder) return; const { data } = await command("Page.captureScreenshot", { format: "png", captureBeyondViewport: !name.startsWith("375") && !name.endsWith("ficha") }); fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, "base64")); };
    const go = async url => { await command("Page.navigate", { url: `http://localhost:4338${url}` }); };
    const panel = `(document.querySelector('[data-inventory-panel] [data-inventory-product]')||document.querySelector('[role="dialog"] [data-inventory-product]'))`;
    const inPanel = selector => `${panel}?.querySelector(${JSON.stringify(selector)})`;
    const dialog = `document.querySelector('[role="dialog"]')`;
    const rows = () => evaluate(`[...document.querySelectorAll('[data-product-row]')].map(r=>r.querySelector('button').textContent.trim())`);
    const waitRows = async expected => { try { await poll(async () => JSON.stringify(await rows()) === JSON.stringify(expected)); } catch { assert.deepEqual(await rows(), expected); } };
    const tab = async name => { await click(`[...${panel}.querySelectorAll('[role="tab"]')].find(t=>t.textContent===${JSON.stringify(name)})`, `pestaña ${name}`); await waitFor(`${panel}.querySelector('[role="tab"][aria-selected="true"]').textContent===${JSON.stringify(name)}`, `pestaña ${name} activa`); };
    const openProduct = async (name) => { await click(`[...document.querySelectorAll('[data-product-row] button')].find(b=>b.textContent.trim()===${JSON.stringify(name)})`, name); await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent===${JSON.stringify(name)}`, `ficha de ${name}`); };
    const last = suffix => mutations.filter(m => m.path.endsWith(suffix)).at(-1);
    const noOverflow = async label => assert.ok(await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, `no horizontal overflow: ${label}`);
    const noRawCodes = async () => { const page = await text(); for (const code of ["PRICE_VERSION_CONFLICT", "CATEGORY_IN_USE", "VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "INVALID_INVENTORY", "SKU_TAKEN", "SKU_REPEATED", "VARIANT_REPEATED", "VARIANT_LIMIT", "STOCK_NOT_ALLOWED", "COST_NEEDS_PRICE"]) assert.ok(!page.includes(code), `raw ${code}`); };

    // 1. Empty inventory.
    await viewport(1440);
    await go("/dashboard/inventario");
    await waitFor(`document.querySelector('[data-inventory-empty]')`, "inventario vacío");
    await waitText("Aún no tienes productos.");
    const header = await text();
    for (const part of ["Inventario", "Tus productos, precios y existencias", "Importar / Exportar", "Agregar producto", "Productos", "Valor a costo", "Stock bajo", "Averiados"]) assert.ok(header.includes(part), part);
    for (const absent of ["Editar en hoja de cálculo", "Escanear IMEI"]) assert.ok(!header.includes(absent), `${absent} hidden`);
    // I-5b: «Celulares» (UNIT) and «Accesorios» (QUANTITY); I-7: «Servicios» (SERVICE).
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-chip]')].map(c=>c.textContent.trim())`), ["Todos", "Celulares", "Accesorios", "Servicios", "Stock bajo", "Agotados", "Averiados", "Sin precio", "Usados"]);
    assert.equal(await evaluate(`document.querySelector('[data-import-export]').getAttribute('href')`), "/dashboard/inventario/importar");
    assert.equal(await evaluate(`document.querySelector('#inventory-search').placeholder`), "Busca por modelo («13 pro»), nombre, diseño, código o IMEI");
    assert.equal(await evaluate(`document.querySelector('aside nav[aria-label="Principal"] a[href="/dashboard/inventario"]')?.getAttribute('aria-current')`), "page");
    checks.push("Empty inventory: header «Inventario · Tus productos, precios y existencias» with «Importar / Exportar» (→ importar) and «Agregar producto»; four figures (Averiados since I-4); chips Todos, Celulares, Accesorios (I-5b), Servicios (I-7), Stock bajo, Agotados, Averiados, Sin precio, Usados; the spreadsheet link hidden");

    // 2. Loaded list, grouped by reference, paginated.
    empty = false;
    await command("Page.reload");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===3`, "primera página");
    assert.deepEqual(await rows(), ["Cargador 20 W USB-C", "Forro 13 Pro rojo", "Forro 13 Pro verde"]);
    await click(`document.querySelector('[data-next-page]')`, "Siguiente");
    await waitRows(["Forro iPhone 13 Pro", "Samsung A54 usado"]);
    const forroRow = `document.querySelector('[data-product-row="${forro.id}"]')`;
    const rowText = await evaluate(`${forroRow}.innerText.replace(/\\s+/g," ")`);
    for (const part of ["Transparente · $ 25.000 · 12", "Mármol negro · $ 35.000 · 2", "Silicona azul · $ 30.000 · 0", "MagSafe · $ 45.000 · 6", "$ 25.000 – 45.000", "Margen 51 – 52 %", "20 disp.", "Stock bajo", "Por cantidad", "Genérico"])
      assert.ok(rowText.includes(part), `${part} in «${rowText}»`);
    assert.deepEqual(await evaluate(`[...${forroRow}.querySelectorAll('[data-variant-chip]')].map(c=>c.dataset.variantChip)`), ["ok", "low", "out", "ok"], "orange when low, red when out");
    const figures = await evaluate(`[...document.querySelectorAll('[data-inventory-figure]')].map(f=>f.innerText.replace(/\\s+/g," "))`);
    assert.ok(figures[0].includes("5") && figures[0].includes("8 variantes"), figures[0]);
    assert.ok(figures[1].includes("$ 1.299.000") && figures[1].includes("Precio de venta: $ 2"), figures[1]);
    assert.ok(figures[2].includes("2") && figures[2].includes("1 agotado"), figures[2]);
    await shot("1440-lista");
    checks.push("List grouped by reference: variant chips «design · price · stock» (orange low, red out), price range, margin, units with a bar against the minimum, status; 3 per page with «Siguiente»; figures from GET /inventory/summary (5 products, 8 variants, value at cost $ 1.299.000)");

    // 3. Search: by model (list filtered with the same key) and by barcode reader (Enter opens the exact variant).
    await fill("#inventory-search", "13pro");
    await waitRows(["Forro 13 Pro rojo", "Forro 13 Pro verde", "Forro iPhone 13 Pro"]);
    await fill("#inventory-search", "marmol");
    await waitRows(["Forro iPhone 13 Pro"]);
    await fill("#inventory-search", "7701234567890");
    await evaluate(`document.querySelector('#inventory-search').form.requestSubmit()`);
    await waitFor(`location.search.includes("variante=${mn.id}")&&${panel}`, "el lector abre la variante");
    await waitText("Código de barras encontrado.");
    await waitFor(`${panel}.querySelector('#stock-variant')?.value===${JSON.stringify(mn.id)}`, "Existencias de Mármol negro");
    assert.equal(last("/search")?.method, undefined, "the search is a GET");
    await fill("#inventory-search", "crg-20w");
    await evaluate(`document.querySelector('#inventory-search').form.requestSubmit()`);
    await waitFor(`location.search.includes("variante=${crg.id}")`, "SKU exacto");
    await setValue("#inventory-search", "");
    await click(button("Cerrar la ficha del producto") + `??document.querySelector('[aria-label="Cerrar la ficha del producto"]')`, "Cerrar");
    checks.push("Search: «13pro» (model) and «marmol» (design) filter the list; the barcode reader types 7701234567890 + Enter and the exact match opens Mármol negro in Existencias; an exact SKU too");

    // 4. Filters.
    for (const [chip, expected] of [["lowStock", ["Cargador 20 W USB-C", "Forro iPhone 13 Pro"]], ["outOfStock", ["Forro iPhone 13 Pro"]], ["noPrice", ["Forro 13 Pro verde"]], ["used", ["Samsung A54 usado"]]]) {
      await click(`document.querySelector('[data-chip="${chip}"]')`, chip);
      await waitFor(`document.querySelector('[data-chip="${chip}"]').getAttribute('aria-pressed')==="true"`, `filtro ${chip}`);
      await waitRows(expected);
    }
    await click(`document.querySelector('[data-chip="all"]')`, "Todos");
    checks.push("Filters: Stock bajo, Agotados, Sin precio and Usados query the API and list the matching references");

    // 5. Categories dialog: create, rename, reorder, delete (in use refused).
    await click(`document.querySelector('[data-open-categories]')`, "Categorías");
    await waitFor(`${dialog}?.querySelector('[data-categories]')`, "diálogo de categorías");
    for (const [index, name] of ["Accesorios", "Celulares", "Temporal"].entries()) { await fill("#category-new", name); await click(button("Crear", dialog), "Crear"); await waitFor(`${dialog}.querySelectorAll('[data-category]').length===${index + 1}&&!document.querySelector('#category-new').value`, name); }
    const temporal = categories.find(c => c.name === "Temporal");
    await setValue(`#category-${temporal.id}`, "Repuestos");
    await click(`[...${dialog}.querySelectorAll('[data-category="${temporal.id}"] button')].find(b=>b.textContent==='Guardar')`, "Guardar");
    await waitFor(`${dialog}.innerText.includes("Categoría renombrada.")`, "renombrada");
    await click(`${dialog}.querySelector('[aria-label="Subir Repuestos"]')`, "Subir");
    await waitFor(`[...${dialog}.querySelectorAll('[data-category] input')].map(i=>i.value).join()==="Accesorios,Repuestos,Celulares"`, "orden nuevo");
    assert.deepEqual(last("/categories/order").body.ids, [categories.find(c => c.name === "Accesorios").id, temporal.id, categories.find(c => c.name === "Celulares").id]);
    forro.categoryId = categories.find(c => c.name === "Accesorios").id;
    await click(`${dialog}.querySelector('[aria-label="Eliminar Celulares"]')`, "Eliminar Celulares");
    await waitFor(`!${dialog}.querySelector('[data-category="${categories.find(c => c.name === "Celulares")?.id}"]')`, "eliminada");
    await setValue("#category-new", ""); await click(`${dialog}.querySelector('[aria-label="Eliminar Accesorios"]')`, "Eliminar Accesorios");
    await waitFor(`${dialog}.innerText.includes("La categoría tiene productos")`, "categoría en uso");
    await noRawCodes();
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(`!document.querySelector('[role="dialog"]')`, "diálogo cerrado");
    await setValue("#inventory-category", forro.categoryId);
    await waitFor(`document.querySelectorAll('[data-product-row]').length===1`, "filtro de categoría");
    checks.push("Categories dialog: create three, rename, move up (PUT with the full order), delete an unused one; one in use is refused in Spanish («La categoría tiene productos»); the category filter lists its references");

    // 6. The ficha and each tab (keyboard between tabs).
    await waitFor(`document.querySelector('[data-product-row="${forro.id}"]')`, "fila del forro");
    await openProduct("Forro iPhone 13 Pro");
    await setValue("#inventory-category", ""); // after opening it: without the filter it is on the second page
    assert.deepEqual(await evaluate(`[...${panel}.querySelectorAll('[role="tab"]')].map(t=>t.textContent)`), ["Variantes", "Existencias", "Ficha", "Movimientos"]);
    assert.deepEqual(await evaluate(`[...${panel}.querySelectorAll('[data-variant-row]')].map(r=>r.innerText.replace(/\\s+/g," ").trim())`),
      ["Transparente FIP13P-TR También: iPhone 13 Pro $ 25.000 $ 12.000 12", "Mármol negro FIP13P-MN También: iPhone 13 Pro $ 35.000 $ 17.000 2", "Silicona azul FIP13P-SA $ 30.000 $ 14.500 0", "MagSafe FIP13P-MS $ 45.000 $ 22.000 6"]);
    await evaluate(`${panel}.querySelector('[role="tab"][aria-selected="true"]').focus()`);
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
    await waitFor(`document.activeElement?.textContent==="Existencias"&&${panel}.querySelector('#panel-stock')`, "flecha a Existencias");
    await tab("Ficha");
    // textContent: some headings are upper case only through CSS.
    for (const part of ["Producto", "Variante · Transparente", "Fotos", "También sirve para", "Apple iPhone 13 Pro", "Agregar modelo", "Archivar producto"])
      await waitFor(`${panel}.textContent.replace(/\\s+/g," ").includes(${JSON.stringify(part)})`, part);
    await tab("Movimientos");
    await waitText("Aún no hay movimientos.");
    await tab("Variantes");
    checks.push("Ficha: tabs Variantes (design · code, price / cost, stock), Existencias, Ficha (product, variant, photos, «También sirve para: Apple iPhone 13 Pro» with «Agregar modelo») and Movimientos; arrows move between tabs");

    // 7. Bulk price: preview, confirm; then a version conflict without partial application.
    for (const v of [tr, sa]) await click(`${panel}.querySelector('[data-variant-row="${v.id}"] input[type="checkbox"]')`, v.sku);
    await click(inPanel("[data-open-bulk]"), "Cambiar precio");
    await waitFor(`${dialog}?.querySelector('[data-bulk-price]')`, "diálogo de precio");
    await click(`[...${dialog}.querySelectorAll('label')].find(l=>l.textContent==='Porcentaje')`, "Porcentaje");
    await fill("#bulk-value", "10");
    await click(`${dialog}.querySelector('[data-bulk-review]')`, "Ver vista previa");
    await waitFor(`${dialog}.querySelector('[data-preview-row="${tr.id}"]')`, "vista previa");
    assert.deepEqual(await evaluate(`[...${dialog}.querySelectorAll('[data-preview-row]')].map(r=>r.innerText.replace(/\\s+/g," "))`), ["Transparente $ 25.000 $ 27.500", "Silicona azul $ 30.000 $ 33.000"]);
    await shot("1440-precio-masivo");
    await click(`${dialog}.querySelector('[data-bulk-confirm]')`, "Confirmar precios");
    await waitText("Precio cambiado en 2 variantes.");
    assert.deepEqual(last("/prices").body.change, { mode: "PERCENT", percent: "10" });
    assert.deepEqual(last("/prices").body.items, [{ itemId: tr.id, expectedTermsVersion: 1 }, { itemId: sa.id, expectedTermsVersion: 1 }]);
    await waitFor(`${panel}.querySelector('[data-variant-row="${tr.id}"]').innerText.includes("27.500")`, "precio nuevo en la tabla");
    for (const v of [tr, mn]) await click(`${panel}.querySelector('[data-variant-row="${v.id}"] input[type="checkbox"]')`, v.sku);
    mn.price = "36000"; mn.termsVersion = 2; // another tab changed Mármol negro
    await click(inPanel("[data-open-bulk]"), "Cambiar precio");
    await fill("#bulk-value", "40.000");
    await click(`${dialog}.querySelector('[data-bulk-review]')`, "Ver vista previa");
    await click(`${dialog}.querySelector('[data-bulk-confirm]')`, "Confirmar precios");
    await waitFor(`${dialog}.innerText.includes("El precio de algunas variantes cambió")&&${dialog}.innerText.includes("No se aplicó ningún cambio")`, "conflicto de versión");
    assert.equal(tr.price, "27500", "nothing applied");
    await noRawCodes();
    await click(button("Recargar", dialog), "Recargar");
    await waitFor(`!document.querySelector('[data-bulk-price]')&&${panel}.querySelector('[data-variant-row="${mn.id}"]').innerText.includes("36.000")`, "ficha recargada");
    checks.push("Bulk price: two variants, +10 % with a preview (25.000 → 27.500, 30.000 → 33.000) and expectedTermsVersion per variant; a stale version shows «El precio de algunas variantes cambió… No se aplicó ningún cambio» and «Recargar» shows the current prices");

    // 8. Stock: entry and count; a lost reply retried with the same key.
    await tab("Existencias");
    await setValue("#stock-variant", tr.id);
    await setValue("#movement-type", "IN"); await setValue("#movement-quantity", "5"); await fill("#movement-reason", "Compra al proveedor");
    dropNext = "/movements";
    await click(inPanel("[data-submit-movement]"), "Registrar entrada");
    await waitText("Reintenta: se enviará la misma operación y no se duplicará.");
    await click(button("Reintentar", panel), "Reintentar");
    await waitText("Movimiento registrado.");
    const [lost, retried] = mutations.filter(m => m.path.endsWith("/movements")).slice(-2);
    assert.equal(lost.body.key, retried.body.key); assert.equal(movements.filter(x => x.itemId === tr.id).length, 1, "one movement");
    assert.equal(tr.stock, 17);
    await waitFor(`${inPanel("[data-stock-now]")}?.textContent==="17"`, "stock 17");
    await setValue("#movement-type", "ADJUSTMENT"); await setValue("#movement-quantity", "10"); await fill("#movement-reason", "Conteo de fin de mes");
    await click(inPanel("[data-submit-movement]"), "Registrar ajuste");
    await waitFor(`${inPanel("[data-stock-now]")}?.textContent==="10"`, "conteo 10");
    assert.deepEqual([last("/movements").body.type, last("/movements").body.quantity], ["ADJUSTMENT", 10]);
    await waitFor(`${panel}.querySelectorAll('[data-movements] li').length===2`, "últimos movimientos");
    await tab("Movimientos");
    await waitFor(`${panel}.querySelector('#panel-movements [data-movements]')?.innerText.includes("Conteo de fin de mes")`, "historial");
    checks.push("Stock: «Entrada» 5 with the published route (key), its reply lost and «Reintentar» resending the same key (one movement); «Ajuste» to a count of 10; latest movements in Existencias and the history in Movimientos");

    // 8b. I-4: damaged buckets in Existencias, the losses before confirming, the «Averiados» card and chip.
    await tab("Existencias");
    await setValue("#stock-variant", tr.id);
    await waitFor(`${panel}.querySelector('[data-buckets]')`, "existencias por estado");
    assert.deepEqual(await evaluate(`[...${panel}.querySelectorAll('[data-bucket]')].map(b=>b.innerText.replace(/\\s+/g," "))`), ["10 Disponibles", "0 Averiados", "0 En proveedor"]);
    assert.equal(await evaluate(`${inPanel('[data-bucket-open="WRITE_OFF"]')}.disabled`), true, "nothing damaged: no write-off");
    await click(inPanel('[data-bucket-open="DAMAGE"]'), "Marcar averiado");
    await waitFor(`${dialog}?.querySelector('[data-bucket-action="DAMAGE"]')`, "diálogo de averiado");
    await setValue("#bucket-quantity", "3");
    await click(`${dialog}.querySelector('[data-bucket-confirm]')`, "Confirmar");
    await waitFor(`${dialog}.innerText.includes("El motivo es obligatorio")`, "motivo obligatorio");
    await fill("#bucket-reason", "Se cayó en vitrina");
    await click(`${dialog}.querySelector('[data-bucket-confirm]')`, "Confirmar");
    await waitText("Marcado como averiado: 3 unidades.");
    assert.deepEqual([tr.stock, tr.damagedStock], [7, 3]);
    assert.deepEqual([last("/buckets").body.action, last("/buckets").body.quantity, last("/buckets").body.reason], ["DAMAGE", 3, "Se cayó en vitrina"]);
    await waitFor(`[...${panel}.querySelectorAll('[data-bucket]')].map(b=>b.innerText.replace(/\\s+/g," ")).join()==="7 Disponibles,3 Averiados,0 En proveedor"`, "cubos actualizados");
    await click(inPanel('[data-bucket-open="WRITE_OFF"]'), "Dar de baja");
    await setValue("#bucket-quantity", "2"); await fill("#bucket-reason", "Pantalla rota, sin arreglo");
    await waitFor(`${dialog}.querySelector('[data-loss-preview]')?.innerText.replace(/\\s+/g," ").includes("Pérdida: $ 24.000 ($ 12.000 de costo por unidad)")`, "pérdida antes de confirmar");
    await shot("1440-baja");
    await click(`${dialog}.querySelector('[data-bucket-confirm]')`, "Dar de baja");
    await waitText("Dado de baja: 2 unidades · pérdida $ 24.000.");
    await click(inPanel('[data-bucket-open="SEND_TO_SUPPLIER"]'), "Enviar al proveedor");
    await setValue("#bucket-quantity", "1"); await fill("#bucket-reason", "Garantía del proveedor"); await fill("#bucket-supplier", "Distribuidora Andina");
    await click(`${dialog}.querySelector('[data-bucket-confirm]')`, "Confirmar");
    await waitText("Enviado al proveedor: 1 unidad.");
    assert.equal(last("/buckets").body.supplierName, "Distribuidora Andina");
    await click(inPanel('[data-bucket-open="DAMAGE"]'), "Marcar averiado");
    await setValue("#bucket-quantity", "8"); await fill("#bucket-reason", "Demasiadas");
    await click(`${dialog}.querySelector('[data-bucket-confirm]')`, "Confirmar");
    await waitFor(`${dialog}.innerText.includes("Solo hay 7 unidades en «Disponible».")`, "saldo insuficiente local");
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(`!document.querySelector('[data-bucket-action]')`, "diálogo cerrado");
    await waitFor(`${panel}.querySelector('[data-movements]')?.innerText.includes("Enviado al proveedor")&&${panel}.querySelector('[data-movements]').innerText.replace(/\\s+/g," ").includes("Pérdida $ 24.000")`, "historial con traslados y bajas");
    await waitFor(`document.querySelector('[data-inventory-figure="Averiados"]')?.innerText.replace(/\\s+/g," ").includes("Pérdidas del mes: $ 24.000")`, "tarjeta Averiados");
    const card = await evaluate(`document.querySelector('[data-inventory-figure="Averiados"]').innerText.replace(/\\s+/g," ")`);
    assert.ok(card.includes("Averiados 0") && card.includes("1 en proveedor"), card);
    await evaluate(`${panel}.querySelector('[data-buckets]').scrollIntoView({block:"start"})`);
    await shot("1440-averiados-ficha");
    await click(inPanel('[data-bucket-open="RETURN_FROM_SUPPLIER"]'), "Vuelve del proveedor");
    await setValue("#bucket-quantity", "1"); await fill("#bucket-reason", "Lo cambiaron");
    await click(`${dialog}.querySelector('[data-bucket-confirm]')`, "Confirmar");
    await waitText("Volvió del proveedor: 1 unidad.");
    await click(inPanel('[data-bucket-open="DAMAGE"]'), "Marcar averiado");
    await setValue("#bucket-quantity", "1"); await fill("#bucket-reason", "Rayado");
    await click(`${dialog}.querySelector('[data-bucket-confirm]')`, "Confirmar");
    await waitText("Marcado como averiado: 1 unidad.");
    await click(button("Cerrar la ficha del producto") + `??document.querySelector('[aria-label="Cerrar la ficha del producto"]')`, "Cerrar");
    await click(`document.querySelector('[data-chip="damaged"]')`, "Averiados");
    await waitRows(["Forro iPhone 13 Pro"]);
    assert.ok((await evaluate(`document.querySelector('[data-product-row="${forro.id}"] [data-row-damaged]')?.textContent`)).includes("1 averiado"));
    await noRawCodes();
    await openProduct("Forro iPhone 13 Pro");
    await click(`document.querySelector('[data-chip="all"]')`, "Todos"); // after opening it: without the filter it is on the second page
    checks.push("I-4 in Existencias: «Existencias por estado» (Disponibles, Averiados, En proveedor) with the six actions; «Marcar averiado» requires a reason; «Dar de baja» shows «Pérdida: $ 24.000» before confirming; «Enviar al proveedor» sends the supplier; an amount above the bucket is refused before sending; the history joins each transfer and shows the loss; the «Averiados» card (units, at supplier, losses of the month) and the «Averiados» chip with «n averiados» in the row");

    // 9. I-8b: «Nuevo producto» with quick variants, the common values and the question, a row edited and removed, the summary.
    await click(`document.querySelector('[data-new-product-open]')`, "Agregar producto");
    await waitFor(`document.querySelector('[data-new-product]')`, "formulario nuevo");
    await click(`document.querySelector('[data-submit-product]')`, "Crear producto");
    await waitText("Escribe el nombre del producto.");
    assert.ok((await text()).includes(PHOTO_NOTICE), "the photos notice of I-8a");
    await fill("#new-product-name", "Vidrio templado 9H");
    await waitFor(`!document.body.innerText.includes("Escribe el nombre del producto.")`, "el error se va al corregir");
    assert.equal(await evaluate(`document.querySelector('[data-mode-option="list"] input').checked`), true, "I-9: the list by default");
    await click(`document.querySelector('[data-mode-option="combine"] input')`, "Combinar atributos");
    await setValue("#attribute-0-values", "iPhone 13, iPhone 14, iPhone 15");
    await click(`document.querySelector('[data-add-attribute]')`, "Agregar atributo");
    await fill("#attribute-1-name", "Acabado"); await setValue("#attribute-1-values", "Mate\nBrillante");
    await waitFor(`document.querySelectorAll('[data-variant-draft]').length===6`, "seis combinaciones");
    await waitFor(`document.querySelector('#row-0-sku').value==="VIDTE9H-IPH13-MATE"&&document.querySelector('#row-5-sku').value==="VIDTE9H-IPH15-BRIL"`, "SKU sugeridos");
    await fill("#common-price", "15000"); await fill("#common-cost", "4000"); await fill("#common-minimum", "5"); await fill("#common-initial", "10");
    await waitFor(`[...document.querySelectorAll('[id^="row-"][id$="-price"]')].every(i=>i.value==="15.000")`, "precio común en las filas");
    await fill("#row-1-price", "18000");
    await fill("#common-price", "16000");
    await waitFor(`document.querySelector('[data-common-question]')?.innerText.includes("1 fila tiene otro valor que escribiste a mano")`, "pregunta del valor común");
    await shot("1440-alta-rapida-pregunta");
    await click(`document.querySelector('[data-apply-untouched]')`, "Solo a las que no toqué");
    assert.deepEqual(await evaluate(`[0,1,2].map(i=>document.querySelector('#row-'+i+'-price').value)`), ["16.000", "18.000", "16.000"]);
    await fill("#row-0-minimumStock", "2"); await fill("#common-minimum", "6");
    await click(`document.querySelector('[data-apply-all]')`, "A todas las filas");
    assert.ok(await evaluate(`[...document.querySelectorAll('[id$="-minimumStock"]')].every(i=>i.value==="6")`), "applied to every row");
    await fill("#row-2-initialStock", "4");
    await click(`document.querySelector('[data-remove-row="5"]')`, "Quitar fila");
    await waitFor(`document.querySelectorAll('[data-variant-draft]').length===5&&document.querySelector('[data-restore-rows]')`, "fila quitada");
    await fill("#row-3-sku", "CRG-20W");
    await waitFor(`document.querySelector('[data-variant-draft="3"] [data-sku-problem]')?.textContent==="Ya existe en tu inventario."`, "SKU ocupado al escribir");
    await fill("#row-3-sku", "VID-9H-14-BR");
    await waitFor(`!document.querySelector('[data-sku-problem]')`, "SKU libre");
    const summaryNow = await evaluate(`document.querySelector('[data-quick-summary]').innerText.replace(/\\s+/g," ")`);
    assert.ok(summaryNow.includes("Se crean 5 variantes. Entran 44 unidades.") && summaryNow.includes("Valor a costo: $ 176.000"), summaryNow);
    await evaluate(`document.querySelector('[data-quick-rows]').scrollIntoView({block:"start"})`);
    await shot("1440-alta-rapida");
    await click(`document.querySelector('[data-submit-product]')`, "Crear producto con 5 variantes");
    await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent==="Vidrio templado 9H"`, "ficha del nuevo");
    await waitText("Producto creado con 5 variantes y 44 unidades en existencia.");
    const created = last("/products/quick").body;
    assert.deepEqual(created.product, { name: "Vidrio templado 9H", kind: "QUANTITY", categoryId: null, brand: null, description: null });
    assert.deepEqual(created.variants.map(v => [v.sku, v.price, v.cost, v.minimumStock, v.initialStock, v.attributes.map(a => `${a.name}=${a.value}`).join()]), [
      ["VIDTE9H-IPH13-MATE", "16000", "4000", 6, 10, "Diseño=iPhone 13,Acabado=Mate"], ["VIDTE9H-IPH13-BRIL", "18000", "4000", 6, 10, "Diseño=iPhone 13,Acabado=Brillante"],
      ["VIDTE9H-IPH14-MATE", "16000", "4000", 6, 4, "Diseño=iPhone 14,Acabado=Mate"], ["VID-9H-14-BR", "16000", "4000", 6, 10, "Diseño=iPhone 14,Acabado=Brillante"],
      ["VIDTE9H-IPH15-MATE", "16000", "4000", 6, 10, "Diseño=iPhone 15,Acabado=Mate"]]);
    assert.equal(movements.filter(x => x.reason === "Alta inicial").length, 5, "one «Alta inicial» per row with stock");
    await waitFor(`${panel}.querySelectorAll('[data-variant-row]').length===5`, "cinco variantes en la ficha");
    checks.push("I-8b «Nuevo producto» at 1440 px: two attributes (3 designs × 2 finishes) give 6 rows with SKU suggested by the API (VIDTE9H-IPH13-MATE…); the common price, cost, minimum and initial stock go to every row; a row typed by hand makes the change ask «¿Dónde lo aplico?» (only untouched keeps 18.000; «A todas las filas» overrides); a removed row can come back; a SKU taken in the account is marked while typing; the summary says «Se crean 5 variantes. Entran 44 unidades» and «Valor a costo: $ 176.000»; one POST /inventory/products/quick creates everything and each row with stock enters as «Alta inicial»");

    // 9a. «Agregar variantes» to the new product with the same form and «Copiar valores de…».
    const vidrio = products.find(x => x.name === "Vidrio templado 9H"), brillo13 = variantsOf(vidrio)[1];
    await click(inPanel("[data-add-variant]"), "Agregar variantes");
    await waitFor(`document.querySelector('[data-add-variants]')`, "formulario de variantes");
    await click(`document.querySelector('[data-mode-option="combine"] input')`, "Combinar atributos");
    assert.deepEqual(await evaluate(`[0,1].map(i=>document.querySelector('#attribute-'+i+'-name').value)`), ["Diseño", "Acabado"], "the attributes of the reference");
    await setValue("#attribute-0-values", "iPhone 16"); await setValue("#attribute-1-values", "Mate");
    await waitFor(`document.querySelector('#row-0-sku')?.value==="VIDTE9H-IPH16-MATE"`, "SKU sugerido");
    await setValue("#copy-from", brillo13.id);
    await waitFor(`document.querySelector('#row-0-price').value==="18.000"`, "valores copiados");
    await fill("#row-0-sku", "VIDTE9H-IPH13-MATE");
    await waitFor(`document.querySelector('[data-sku-problem]')`, "SKU ocupado");
    await click(`document.querySelector('[data-add-variants] [data-submit-product]')`, "Agregar 1 variante");
    await waitText("Ese SKU ya existe en tu inventario.");
    await setValue("#row-0-sku", "");
    await waitFor(`document.querySelector('#row-0-sku').value==="VIDTE9H-IPH16-MATE"&&!document.querySelector('[data-sku-problem]')`, "SKU sugerido otra vez");
    await shot("1440-agregar-variantes");
    await click(`document.querySelector('[data-add-variants] [data-submit-product]')`, "Agregar 1 variante");
    await waitText("Variante agregada con 1 variante. Registra una entrada para cargar existencias.");
    await waitFor(`${panel}.querySelectorAll('[data-variant-row]').length===6`, "sexta variante");
    const addedBody = last("/variants/bulk").body;
    assert.ok(!("product" in addedBody));
    assert.deepEqual([addedBody.variants[0].price, addedBody.variants[0].cost, addedBody.variants[0].minimumStock, addedBody.variants[0].initialStock], ["18000", "4000", 6, 0]);
    checks.push("I-8b «Agregar variantes»: the same form with the attributes of the reference; «Copiar valores de…» takes price, cost and minimum of the chosen variant (initial stock 0); a SKU taken is refused in Spanish before sending; POST /inventory/products/:id/variants/bulk adds «iPhone 16 · Mate»");

    // 9b. I-8b bulk edit: cost and minimum stock without touching the price; each variant a new terms version.
    const [mate13, , mate14] = variantsOf(vidrio);
    for (const v of [mate13, mate14]) await click(`${panel}.querySelector('[data-variant-row="${v.id}"] input[type="checkbox"]')`, v.sku);
    await click(inPanel("[data-open-bulk]"), "Editar precio, costo o mínimo");
    await waitFor(`document.querySelector('[data-bulk-price]')`, "edición masiva");
    await fill("#bulk-cost", "4500"); await fill("#bulk-minimum", "8");
    await click(`document.querySelector('[data-bulk-review]')`, "Ver vista previa");
    await waitFor(`document.querySelector('[data-preview-row="${mate13.id}"]')`, "vista previa");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-preview-row]')].map(r=>r.innerText.replace(/\\s+/g," ").trim())`), ["iPhone 13 · Mate $ 16.000 $ 4.000 $ 4.500 6 8", "iPhone 14 · Mate $ 16.000 $ 4.000 $ 4.500 6 8"]);
    await shot("1440-editar-varias");
    await click(`document.querySelector('[data-bulk-confirm]')`, "Confirmar cambios");
    await waitText("Cambios guardados en 2 variantes.");
    const bulkBody = last("/prices").body;
    assert.ok(!("change" in bulkBody)); assert.deepEqual([bulkBody.cost, bulkBody.minimumStock], ["4500", 8]);
    assert.deepEqual(bulkBody.items, [{ itemId: mate13.id, expectedTermsVersion: 1, expectedDataVersion: 1 }, { itemId: mate14.id, expectedTermsVersion: 1, expectedDataVersion: 1 }]);
    assert.deepEqual([mate13.cost, mate13.minimumStock, mate13.termsVersion, mate14.termsVersion, mate13.price], ["4500", 8, 2, 2, "16000"]);
    checks.push("I-8b bulk edit «Editar precio, costo o mínimo»: price empty (unchanged), cost 4.500 and minimum 8 with a preview per column; POST /inventory/prices without change, with expectedDataVersion per variant; each variant a new terms version; «Cambios guardados en 2 variantes.»");

    // 9c. F4-7: «Nuevo producto» no longer offers «Servicio» (services are registered in Servicio técnico). One created before is still read.
    await click(`document.querySelector('[data-new-product-open]')`, "Agregar producto");
    await waitFor(`document.querySelector('[data-service-retired]')`, "aviso de servicios");
    assert.equal((await evaluate(`document.querySelector('[data-service-retired]').textContent`)).replace(/\s+/g, " ").trim(), "Los servicios se registran en Servicio técnico.");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-kind-option]')].map(o=>o.dataset.kindOption)`), ["QUANTITY", "UNIT"], "no «Servicio» option");
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(`!document.querySelector('[data-new-product]')`, "alta cerrada");
    const oldService = product("Cambio de pantalla", { kind: "SERVICE" }); item(oldService, "CAMDEPA", { price: "80000" });
    await click(`document.querySelector('[data-chip="services"]')`, "chip Servicios");
    await waitFor(`[...document.querySelectorAll('[data-product-row] button')].some(b=>b.textContent.trim()==="Cambio de pantalla")`, "servicio anterior en la lista");
    await click(`[...document.querySelectorAll('[data-product-row] button')].find(b=>b.textContent.trim()==="Cambio de pantalla")`, "Cambio de pantalla");
    await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent==="Cambio de pantalla"`, "ficha del servicio");
    await tab("Existencias");
    await waitFor(`${panel}.querySelector('[data-service-stock]')`, "un servicio no lleva existencias");
    assert.equal(await evaluate(`Boolean(${panel}.querySelector('[data-movement-form], [data-quick]'))`), false, "no stock actions for a service");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===1`, "solo el servicio");
    const serviceRow = (await evaluate(`document.querySelector('[data-product-row]').innerText`)).replace(/\s+/g, " ");
    assert.ok(serviceRow.includes("Sin existencias") && serviceRow.includes("Servicio") && !serviceRow.includes("Agotado"), serviceRow);
    await click(`document.querySelector('[data-chip="all"]')`, "chip Todos");
    checks.push("F4-7: «Nuevo producto» offers «Por cantidad» and «Por unidad (IMEI)» only, with «Los servicios se registran en Servicio técnico.»; a service created before is listed by the «Servicios» chip with «Sin existencias», never «Agotado», and its Existencias tab says it has no stock");

    // 10. Group three products into one reference, with a compatibility conflict.
    await click(button("Cerrar la ficha del producto") + `??document.querySelector('[aria-label="Cerrar la ficha del producto"]')`, "Cerrar");
    await fill("#inventory-search", "forro 13 pro");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===3`, "tres forros");
    for (const p of [forro, rojoP, verdeP]) await click(`document.querySelector('[data-product-row="${p.id}"] input[type="checkbox"]')`, p.name);
    await click(`document.querySelector('[data-open-group]')`, "Agrupar en una referencia");
    await waitFor(`${dialog}?.querySelector('[data-group]')`, "diálogo de agrupar");
    assert.equal(await evaluate(`[...${dialog}.querySelectorAll('input[name="group-target"]')].find(i=>i.checked).parentElement.textContent.includes("Forro iPhone 13 Pro")`), true, "keeps the one with most variants");
    await fill(`#group-value-${rojo.id}`, "Rojo"); await fill(`#group-value-${verde.id}`, "Verde");
    await shot("1440-agrupar");
    await click(`${dialog}.querySelector('[data-group-confirm]')`, "Agrupar");
    await waitFor(`${dialog}?.querySelector('[data-group-conflicts]')`, "conflictos");
    const conflictText = await evaluate(`${dialog}.innerText.replace(/\\s+/g," ")`);
    assert.ok(conflictText.includes("Forro iPhone 13 Pro · Rojo: iPhone 14 estaba rechazada en esa variante."), conflictText);
    const groupBody = last("/group").body;
    assert.deepEqual(groupBody.variants.map(v => [v.itemId, v.attributes?.[0]?.value]).sort(), [[rojo.id, "Rojo"], [verde.id, "Verde"]].sort());
    await click(button("Entendido", dialog), "Entendido");
    await waitFor(`${panel}?.querySelectorAll('[data-variant-row]').length===6`, "referencia con seis variantes");
    assert.ok(["ARCHIVED"].includes(rojoP.status) && verdeP.status === "ARCHIVED");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===1`, "los productos vacíos salen de la lista");
    await noRawCodes();
    checks.push("Grouping: three products selected, the one with most variants stays, a design per moved variant; the result lists the compatibility not copied («Forro iPhone 13 Pro · Rojo: iPhone 14 estaba rechazada en esa variante»); the emptied products leave the list");

    // 11. Widths 1024, 1280 and 1440 with the ficha open: no overflow.
    for (const width of [1024, 1280, 1440]) { await viewport(width); await noOverflow(`${width} px with the ficha`); }
    await waitFor(`${panel}?.querySelector('#inventory-product-title')`, "ficha cargada a 1440");
    await evaluate(`document.querySelector('[data-inventory-panel]')?.scrollTo(0,0)`);
    await shot("1440-ficha");
    assert.ok(await evaluate(`Boolean(${panel}?.querySelector('#inventory-product-title'))`), "the ficha stays loaded");
    await setValue("#inventory-search", "");
    await waitFor(`document.querySelectorAll('[data-product-row]').length===3`, "lista completa");
    for (const width of [1024, 1280]) { await viewport(width); await noOverflow(`${width} px`); }
    checks.push("Widths 1024, 1280 and 1440 px with and without the ficha: no horizontal overflow");

    // 11b. I-8a: «Fotos para todas las variantes» and «Fotos de esta variante» in the ficha (contract 9.12).
    generalPhotos.set(forro.id, [newPhoto(), newPhoto()]); ownPhotos.set(tr.id, [newPhoto(), newPhoto()]);
    const [g1, g2] = generalOf(forro), [trPhoto, trSecond] = ownOf(tr);
    const pngFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "i-8a-photo-")), "foto.png");
    fs.writeFileSync(pngFile, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    const pickFile = async selector => { const { root } = await command("DOM.getDocument", { depth: -1, pierce: true }); const { nodeId } = await command("DOM.querySelector", { nodeId: root.nodeId, selector }); await command("DOM.setFileInputFiles", { nodeId, files: [pngFile] }); };
    const generalIds = () => evaluate(`[...${panel}.querySelectorAll('[data-general-photo]')].map(e=>e.dataset.generalPhoto)`);
    const photosTab = async () => { await tab("Ficha"); await waitFor(`${panel}?.querySelector('[data-general-photos]')&&${panel}.querySelector('[data-variant-photos] [data-variant-photo-source]')`, "secciones de fotos"); };
    await viewport(1440);
    await go(`/dashboard/inventario?producto=${forro.id}`);
    await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent==="Forro iPhone 13 Pro"`, "ficha del forro");
    await photosTab();
    assert.deepEqual(await generalIds(), [g1.id, g2.id]);
    let photoText = await evaluate(`${panel}.querySelector('[data-general-photos]').textContent.replace(/\\s+/g," ")`);
    for (const part of ["Fotos para todas las variantes", "2 de 8", "La primera es la principal", "Principal", "Foto de la tarjeta en la tienda", "La foto principal de arriba."]) assert.ok(photoText.includes(part), `${part} in «${photoText}»`);
    assert.equal(await evaluate(`${panel}.querySelectorAll('[data-general-photo] [data-photo-main]').length`), 1);
    assert.ok((await evaluate(`${panel}.querySelector('[data-variant-photos]').textContent`)).includes("Fotos de esta variante · Transparente"));
    assert.ok((await evaluate(`${panel}.querySelector('[data-variant-photo-source]').textContent`)).includes("Muestra sus propias fotos"));
    await evaluate(`${panel}.querySelector('[data-general-photos]').scrollIntoView({block:"start"})`);
    await shot("1440-fotos-ficha");
    // Order: the second photo moves first and becomes the main one; «Hacer principal» moves it back.
    await click(`${panel}.querySelector('[data-general-photo="${g1.id}"] [data-photo-right]')`, "Mover después");
    await waitFor(`${panel}.querySelector('[data-general-photo]')?.dataset.generalPhoto===${JSON.stringify(g2.id)}`, "la segunda queda primera");
    assert.deepEqual(last("/images/order").body.imageIds, [g2.id, g1.id]);
    await click(`${panel}.querySelector('[data-general-photo="${g1.id}"] [data-photo-make-main]')`, "Hacer principal");
    await waitText("Foto principal actualizada.");
    await waitFor(`${panel}.querySelector('[data-general-photo]')?.dataset.generalPhoto===${JSON.stringify(g1.id)}`, "la primera vuelve a ser principal"); // the message comes before the ficha is read again
    assert.deepEqual(await generalIds(), [g1.id, g2.id]);
    // Upload: the file with its own operation; then delete with the impact the server counted.
    await pickFile("[data-general-upload]");
    await waitFor(`${panel}.querySelectorAll('[data-general-photo]').length===3`, "tercera foto");
    const upload = mutations.filter(x => x.path === `/api/inventory/products/${forro.id}/images`).at(-1);
    assert.ok(upload.body.operationId && upload.body.image, "multipart with operationId and the file");
    await click(`${panel}.querySelector('[data-general-photo="${g2.id}"] [data-photo-remove]')`, "Quitar foto 2");
    await waitFor(`${panel}.querySelector('[data-photo-impact]')?.textContent==="Ninguna variante se queda sin foto."`, "impacto de quitar");
    await click(`${panel}.querySelector('[data-photo-confirm-remove]')`, "Quitar foto");
    await waitFor(`${panel}.querySelectorAll('[data-general-photo]').length===2&&!${panel}.querySelector('[data-general-photo="${g2.id}"]')`, "foto quitada");
    // Another variant without photos of its own shows the general ones.
    await setValue("#card-variant", mn.id);
    await waitFor(`${panel}.querySelector('[data-variant-photo-source]')?.textContent==="Sin fotos propias: muestra las fotos para todas las variantes."`, "Mármol negro usa las generales");
    await setValue("#card-variant", tr.id);
    await waitFor(`${panel}.querySelector('[data-variant-photo="${trPhoto.id}"]')`, "foto de Transparente");
    // «Usar para todas»: the variant's photo moves to the end of the general ones, with the same file.
    await click(`${panel}.querySelector('[data-variant-photo="${trPhoto.id}"] [data-photo-promote]')`, "Usar para todas");
    await waitText("La foto pasó a «Fotos para todas las variantes».");
    await waitFor(`${panel}.querySelectorAll('[data-general-photo]').length===3&&!${panel}.querySelector('[data-variant-photo="${trPhoto.id}"]')`, "tres generales");
    assert.equal(generalOf(forro).at(-1).imageUrl, trPhoto.imageUrl, "the same file, last");
    // Deleting the last photo of the variant: it falls back to the general ones.
    await click(`${panel}.querySelector('[data-variant-photo="${trSecond.id}"] [data-variant-photo-remove]')`, "Quitar foto de la variante");
    await waitFor(`${panel}.querySelector('[data-photo-impact]')?.textContent==="Ninguna variante se queda sin foto."`, "impacto de la variante");
    await click(`${panel}.querySelector('[data-photo-confirm-remove]')`, "Quitar foto");
    await waitFor(`${panel}.querySelector('[data-variant-photo-source]')?.textContent==="Sin fotos propias: muestra las fotos para todas las variantes."`, "Transparente usa las generales");
    // Without general photos, deleting the only photo says what leaves the store.
    generalPhotos.set(cargador.id, [newPhoto()]);
    await go(`/dashboard/inventario?producto=${cargador.id}`);
    await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent==="Cargador 20 W USB-C"`, "ficha del cargador");
    await photosTab();
    await click(`${panel}.querySelector('[data-general-photo] [data-photo-remove]')`, "Quitar única foto");
    await waitFor(`${panel}.querySelector('[data-photo-impact]')?.textContent==="1 variante se queda sin foto y el producto sale de la tienda."`, "impacto: sale de la tienda");
    await click(button("Cancelar", panel), "Cancelar");
    await waitFor(`!${panel}.querySelector('[data-photo-impact]')`, "cancelado");
    await noRawCodes(); await noOverflow("1440 px photos");
    checks.push("I-8a ficha at 1440 px: «Fotos para todas las variantes» (2 de 8, «Principal» on the first, «Foto de la tarjeta en la tienda»), order with arrows (PUT with the whole list) and «Hacer principal»; upload by multipart with its operation; «Quitar» shows the server's impact before confirming («1 variante se queda sin foto y el producto sale de la tienda»); «Fotos de esta variante» with its own photos, «Usar para todas» (moves the photo to the end of the general ones) and the fallback text");

    // 12. Mobile 375: cards, quick − / + with «Conteo rápido», the ficha as a bottom sheet.
    await viewport(375);
    await go("/dashboard/inventario");
    await waitFor(`document.querySelector('[data-product-row]')`, "lista móvil");
    await noOverflow("375 px list");
    await shot("375-lista");
    await click(`document.querySelector('[data-product-row="${cargador.id}"] [aria-label="Sumar una unidad a Cargador 20 W USB-C"]')`, "+");
    await waitFor(`${dialog}?.querySelector('[data-quick-adjust]')`, "confirmación rápida");
    assert.equal(await evaluate(`document.querySelector('#quick-reason').value`), "Conteo rápido");
    assert.ok((await evaluate(`${dialog}.innerText`)).includes("2 → 3"));
    await setValue("#quick-reason", "");
    await click(`${dialog}.querySelector('[data-quick-confirm]')`, "Confirmar");
    await waitFor(`${dialog}.innerText.includes("El motivo es obligatorio")`, "motivo obligatorio");
    await fill("#quick-reason", "Conteo rápido de vitrina");
    await click(`${dialog}.querySelector('[data-quick-confirm]')`, "Confirmar");
    await waitText("Stock de Cargador 20 W USB-C: 3.");
    assert.deepEqual([last("/movements").body.type, last("/movements").body.quantity, last("/movements").body.reason], ["IN", 1, "Conteo rápido de vitrina"]);
    await openProduct("Cargador 20 W USB-C");
    await waitFor(`document.querySelector('[role="dialog"] [data-inventory-product]')`, "ficha en hoja inferior");
    await noOverflow("375 px ficha");
    await waitFor(`${panel}?.querySelector('#inventory-product-title')`, "ficha cargada a 375");
    await shot("375-ficha");
    await tab("Variantes");
    await click(`${panel}.querySelector('[data-variant-row="${crg.id}"] input[type="checkbox"]')`, "CRG");
    await click(inPanel("[data-open-bulk]"), "Cambiar precio");
    await fill("#bulk-value", "48.000"); await click(`[...document.querySelectorAll('[data-bulk-review]')].at(-1)`, "Vista previa");
    await waitFor(`document.querySelector('[data-preview-row="${crg.id}"]')`, "vista previa móvil");
    await shot("375-precio-masivo");
    await go(`/dashboard/inventario?producto=${forro.id}`);
    await waitFor(`document.querySelector('[role="dialog"] [data-inventory-product]')`, "ficha móvil del forro");
    await photosTab();
    await evaluate(`${panel}.querySelector('[data-general-photos]').scrollIntoView({block:"start"})`);
    await noOverflow("375 px photos");
    await shot("375-fotos-ficha");
    checks.push("I-8a at 375 px: both photo sections fit in the bottom sheet");
    checks.push("Mobile 375 px: cards without overflow; + on a single-variant card asks to confirm «2 → 3» with «Conteo rápido» (editable, required) and sends IN 1; the ficha opens as a bottom sheet; the bulk price preview fits");

    // 12c. I-8b at 375 px: «Nuevo producto» with quick variants and «Agregar variantes», no horizontal overflow.
    await go("/dashboard/inventario");
    await waitFor(`document.querySelector('[data-product-row]')`, "lista móvil");
    await click(`document.querySelector('[data-new-product-open]')`, "Agregar producto");
    await waitFor(`document.querySelector('[data-new-product]')`, "formulario móvil");
    await click(`document.querySelector('[data-mode-option="combine"] input')`, "Combinar atributos");
    await fill("#new-product-name", "Funda silicona"); await setValue("#attribute-0-values", "Rojo, Azul, Verde");
    await fill("#common-price", "20000"); await fill("#common-cost", "7000"); await fill("#common-initial", "3");
    await waitFor(`document.querySelectorAll('[data-variant-draft]').length===3&&document.querySelector('#row-2-sku').value==="FUNSI-VERD"`, "filas móviles");
    await fill("#row-1-initialStock", "5");
    await noOverflow("375 px quick form");
    await evaluate(`document.querySelector('[data-quick-rows]').scrollIntoView({block:"start"})`);
    await shot("375-alta-rapida");
    await waitText("Se crean 3 variantes. Entran 11 unidades.");
    await click(`document.querySelector('[data-submit-product]')`, "Crear producto con 3 variantes");
    await waitText("Producto creado con 3 variantes y 11 unidades en existencia.");
    await waitFor(`document.querySelector('[role="dialog"] [data-inventory-product]')&&${panel}.querySelectorAll('[data-variant-row]').length===3`, "ficha móvil del nuevo");
    await click(inPanel("[data-add-variant]"), "Agregar variantes");
    await waitFor(`document.querySelector('[data-add-variants]')`, "agregar variantes en móvil");
    await click(`document.querySelector('[data-mode-option="combine"] input')`, "Combinar atributos");
    await setValue("#attribute-0-values", "Negro, Rosa");
    await waitFor(`document.querySelectorAll('[data-add-variants] [data-variant-draft]').length===2&&document.querySelector('#row-1-sku').value==="FUNSI-ROSA"`, "dos filas nuevas");
    await noOverflow("375 px add variants");
    await shot("375-agregar-variantes");
    await click(`document.querySelector('[data-add-variants] [data-submit-product]')`, "Agregar 2 variantes");
    await waitText("Variantes agregadas con 2 variantes. Registra una entrada para cargar existencias.");
    await waitFor(`${panel}.querySelectorAll('[data-variant-row]').length===5`, "cinco variantes");
    checks.push("I-8b at 375 px: «Nuevo producto» with 3 colours, a row changed (11 units in the summary), saved; «Agregar variantes» from the bottom sheet adds 2; the form fits without horizontal overflow");

    // 12b. The ficha with damaged units at 375 px.
    await go(`/dashboard/inventario?producto=${forro.id}&variante=${tr.id}`);
    await waitFor(`document.querySelector('[role="dialog"] [data-buckets]')`, "existencias por estado en móvil");
    await noOverflow("375 px buckets");
    await evaluate(`document.querySelector('[role="dialog"] [data-buckets]').scrollIntoView({block:"start"})`);
    await shot("375-averiados-ficha");
    checks.push("Mobile 375 px: «Existencias por estado» and its actions fit in the bottom sheet");

    // 12d. I-9 (contract 9.14): «Lista de variantes» at 1440 and 375 px. The owner's case: «Forros Silicona» with 67 phone models, each
    // with its code and stock and the same price and cost. Pasting 20 models from Excel, «Más» on a row, Enter to the next row, the
    // errors in the exact row, the advanced mode with a repeated attribute, and 5 more for the reference that has 67.
    const MODELS = ["IP 17 Pro Max", "IP 17 Pro", "IP 17", "IP 16 Pro Max", "IP 16", "IP 15", "IP 14", "IP 13", "Redmi Note 13", "Redmi Note 12", "Redmi 13C", "Galaxy S24", "Galaxy S23", "Moto G54", "Moto E13"];
    const siliconas = product("Forros Silicona");
    for (let i = 0; i < 67; i++) item(siliconas, String(161 + i).padStart(5, "0"), { attributes: [{ name: "Modelo", value: MODELS[i] ?? `Galaxy A${i}` }], price: "25000", cost: "9000", stock: i % 4, minimumStock: 1 });
    const paste = (selector, value) => evaluate(`(()=>{const i=document.querySelector(${JSON.stringify(selector)});i.focus();const d=new DataTransfer();d.setData('text/plain',${JSON.stringify(value)});
      return i.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))})()`);
    const enter = async selector => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }); };
    const listErrors = index => evaluate(`document.querySelector('[data-list-errors="${index}"]')?.innerText??""`);
    const excel = (prefix, from) => Array.from({ length: 20 }, (_, i) => `${prefix} ${i + 1}\t${String(from + i).padStart(5, "0")}\t${(i % 3) + 1}`).join("\r\n") + "\r\n";
    const excelStock = 39; // (i % 3) + 1 over 20 rows: 7×1 + 7×2 + 6×3
    for (const width of [1440, 375]) {
      const tag = `${width}`, newName = width === 1440 ? "Forro Antigolpes" : "Forro Mate", from = width === 1440 ? 300 : 400;
      await viewport(width);
      await go("/dashboard/inventario");
      await waitFor(`document.querySelector('[data-product-row]')`, `lista ${tag}`);
      await click(`document.querySelector('[data-new-product-open]')`, "Agregar producto");
      await waitFor(`document.querySelector('[data-new-product] [data-variant-list]')`, `lista de variantes ${tag}`);
      assert.deepEqual(await evaluate(`[document.querySelector('[data-mode-option="list"] input').checked,document.querySelector('#list-attribute').value,document.querySelectorAll('[data-list-row]').length,Boolean(document.querySelector('#common-initial'))]`),
        [true, "Modelo", 3, false], "the list by default, attribute «Modelo», 3 empty rows, the stock in its column");
      await fill("#new-product-name", newName); await fill("#common-price", "20000"); await fill("#common-cost", "8000");
      // Pasting 20 models from Excel (name, code, stock) in the first cell: one row per line.
      assert.equal(await paste("#list-0-name", excel(width === 1440 ? "Modelo" : "Celular", from)), false, "the paste is taken by the list");
      await waitFor(`document.querySelectorAll('[data-list-row]').length===20&&document.querySelector('[data-list-notice]')?.textContent==="Se pegaron 20 filas."`, `20 filas pegadas ${tag}`);
      assert.deepEqual(await evaluate(`[0,19].map(i=>['name','sku','initialStock'].map(c=>document.querySelector('#list-'+i+'-'+c).value))`),
        [[`${width === 1440 ? "Modelo" : "Celular"} 1`, String(from).padStart(5, "0"), "1"], [`${width === 1440 ? "Modelo" : "Celular"} 20`, String(from + 19).padStart(5, "0"), "2"]]);
      // Errors while typing, in the exact row: a repeated name, a code the account has, stock without cost.
      const fifth = await evaluate(`document.querySelector('#list-4-name').value`);
      await fill("#list-5-name", fifth);
      await waitFor(`(document.querySelector('[data-list-errors="5"]')?.innerText??"").includes("Nombre repetido en la lista.")&&document.querySelector('[data-list-errors="4"]')`, "nombre repetido marcado");
      assert.ok(!(await listErrors(6)), "the other rows stay clean");
      await fill("#list-5-name", `${fifth} B`);
      await fill("#list-6-sku", "FIP13P-TR");
      await waitFor(`(document.querySelector('[data-list-errors="6"]')?.innerText??"").includes("Ese código ya existe en tu inventario.")`, "código ocupado al escribir");
      await fill("#list-6-sku", String(from + 6).padStart(5, "0"));
      await setValue("#common-cost", "");
      await waitFor(`document.querySelectorAll('[data-list-errors]').length===20&&document.querySelector('[data-list-errors="0"]').innerText.includes("Con stock inicial, escribe el costo (puede ser 0).")`, "costo obligatorio con stock");
      await fill("#common-cost", "8000");
      await waitFor(`!document.querySelector('[data-list-errors]')`, "sin errores");
      // «Más»: a row with its own price and barcode; the common price no longer goes there.
      await click(`document.querySelector('[data-list-more="2"]')`, "Más");
      await waitFor(`document.querySelector('[data-list-own="2"]')`, "valores propios");
      await fill("#list-2-price", "24000"); await fill("#list-2-barcode", "7709990001");
      await waitFor(`document.querySelector('[data-list-more="2"]').textContent.includes("Más · propios")`, "marca de valores propios");
      if (width === 375) { await noOverflow("375 px list"); await evaluate(`document.querySelector('[data-list-row="2"]').scrollIntoView({block:"start"})`); await shot("375-lista-mas"); }
      // Enter on the last row adds one and goes to it, without sending the form; an empty row is left out.
      await enter("#list-19-initialStock");
      await waitFor(`document.querySelectorAll('[data-list-row]').length===21&&document.activeElement?.id==="list-20-initialStock"`, "Enter agrega una fila");
      await enter("#list-3-name");
      await waitFor(`document.activeElement?.id==="list-4-name"`, "Enter pasa a la fila siguiente");
      assert.equal(mutations.filter(m => m.path.endsWith("/products/quick") && m.body.product?.name === newName).length, 0, "Enter does not send");
      const summary = await evaluate(`document.querySelector('[data-quick-summary]').innerText.replace(/\\s+/g," ")`);
      assert.ok(summary.includes(`Se crean 20 variantes. Entran ${excelStock} unidades.`) && summary.includes(`Valor a costo: $ ${(excelStock * 8000).toLocaleString("es-CO")}`), summary);
      await noOverflow(`${tag} px list`);
      await evaluate(`document.querySelector('[data-variant-list]').scrollIntoView({block:"start"})`);
      await shot(`${tag}-lista-variantes`);
      await click(`document.querySelector('[data-submit-product]')`, "Crear producto con 20 variantes");
      await waitText(`Producto creado con 20 variantes y ${excelStock} unidades en existencia.`);
      const sent = mutations.filter(m => m.path.endsWith("/products/quick")).at(-1).body;
      assert.equal(sent.variants.length, 20);
      assert.deepEqual(sent.variants[2], { sku: String(from + 2).padStart(5, "0"), barcode: "7709990001", attributes: [{ name: "Modelo", value: `${width === 1440 ? "Modelo" : "Celular"} 3` }], condition: "NEW", minimumStock: 0, warrantyDays: 0, price: "24000", cost: "8000", initialStock: 3 });
      assert.ok(sent.variants.every((v, i) => i === 2 || (v.price === "20000" && v.cost === "8000" && !("barcode" in v))), "the others with the common values");
      checks.push(`I-9 at ${tag} px: «Lista de variantes» by default («Modelo», no common stock); 20 models pasted from Excel with code (zeros kept) and stock make 20 rows; a repeated name, a code the account has and stock without cost are marked in the exact row while typing; «Más» gives a row its own price and barcode; Enter goes to the next row and adds one at the end without sending; the summary says 20 variants, ${excelStock} units and their value at cost; one POST creates them`);

      // The advanced mode: two attributes named «Diseño» are not combined; «Usar la lista» or «Son atributos distintos».
      await go("/dashboard/inventario");
      await waitFor(`document.querySelector('[data-product-row]')`, `lista ${tag}`);
      await click(`document.querySelector('[data-new-product-open]')`, "Agregar producto");
      await waitFor(`document.querySelector('[data-new-product]')`, "formulario");
      await fill("#new-product-name", "Vidrio privacidad");
      await click(`document.querySelector('[data-mode-option="combine"] input')`, "Combinar atributos");
      await setValue("#attribute-0-values", "ip 17");
      await click(`document.querySelector('[data-add-attribute]')`, "Agregar atributo");
      await fill("#attribute-1-name", "Diseño"); await setValue("#attribute-1-values", "ip 17 pro, ip 16");
      await waitFor(`document.querySelector('[data-repeated-attribute]')?.innerText.includes("Repetiste «Diseño». ¿Querías variantes separadas? Usa la lista.")`, "aviso de atributo repetido");
      assert.deepEqual(await evaluate(`[document.querySelectorAll('[data-variant-draft]').length,document.querySelector('[data-submit-product]').disabled]`), [0, true], "nothing combined, nothing to save");
      await noOverflow(`${tag} px repeated attribute`);
      await evaluate(`document.querySelector('[data-repeated-attribute]').scrollIntoView({block:"center"})`);
      await shot(`${tag}-atributo-repetido`);
      await click(`document.querySelector('[data-use-list]')`, "Usar la lista");
      await waitFor(`document.querySelector('[data-variant-list]')&&document.querySelector('#list-attribute').value==="Diseño"`, "pasa a la lista");
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('[id$="-name"][id^="list-"]')].map(i=>i.value)`), ["ip 17", "ip 17 pro", "ip 16"], "one row per value");
      await click(`document.querySelector('[data-mode-option="combine"] input')`, "Combinar atributos");
      await waitFor(`document.querySelector('[data-repeated-attribute]')`, "el aviso sigue en el modo avanzado");
      await click(`document.querySelector('[data-combine-anyway]')`, "Son atributos distintos");
      await waitFor(`document.querySelectorAll('[data-variant-draft]').length===2&&document.querySelector('#attribute-1-name').value==="Diseño 2"`, "combinados con otro nombre");
      checks.push(`I-9 at ${tag} px, advanced mode: two attributes «Diseño» show «Repetiste "Diseño". ¿Querías variantes separadas? Usa la lista» and nothing is combined nor saved; «Usar la lista» makes one row per value (ip 17, ip 17 pro, ip 16) with the attribute «Diseño»; «Son atributos distintos: combinar» renames the second «Diseño 2» and gives 2 combinations`);

      // 5 more for the reference with 67 (72 at 375 px): the list with its attribute, a name it already has marked, automatic codes.
      const before = variantsOf(siliconas).length;
      await go(`/dashboard/inventario?producto=${siliconas.id}`);
      await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent==="Forros Silicona"&&${panel}.querySelectorAll('[data-variant-row]').length===${before}`, `ficha con ${before} variantes`);
      await click(inPanel("[data-add-variant]"), "Agregar variantes");
      await waitFor(`document.querySelector('[data-add-variants] [data-variant-list]')`, "agregar con la lista");
      assert.equal(await evaluate(`document.querySelector('#list-attribute').value`), "Modelo", "the attribute of the reference");
      const five = width === 1440 ? ["Moto G85", "redmi note 13", "Galaxy Z Flip 6", "Honor X6", "Tecno Spark 20"] : ["Moto G24", "Galaxy A06", "Honor X7", "Infinix Hot 40", "Oppo A18"];
      if (width === 1440) {
        await paste("#list-0-name", five.map((name, i) => `${name}\t\t${i + 1}`).join("\n"));
        await waitFor(`document.querySelectorAll('[data-add-variants] [data-list-row]').length===5`, "cinco filas");
        assert.equal(await evaluate(`Boolean(document.querySelector('[data-paste-column]'))`), false, "three columns: no question");
      } else {
        // Two columns (name and stock): the second is the code by default; one line asks, and «Stock» moves it.
        await paste("#list-0-name", five.map((name, i) => `${name}\t${i + 1}`).join("\n"));
        await waitFor(`document.querySelectorAll('[data-add-variants] [data-list-row]').length===5&&document.querySelector('[data-paste-column="2"] [data-column-as="sku"]')?.getAttribute('aria-pressed')==="true"&&document.querySelector('#list-0-sku').value==="1"`, "código por defecto");
        await noOverflow("375 px second column");
        await evaluate(`document.querySelector('[data-paste-column="2"]').scrollIntoView({block:"center"})`);
        await shot("375-segunda-columna");
        await click(`document.querySelector('[data-paste-column="2"] [data-column-as="initialStock"]')`, "Stock");
        await waitFor(`[0,1,2,3,4].every(i=>document.querySelector('#list-'+i+'-initialStock').value===String(i+1)&&document.querySelector('#list-'+i+'-sku').value==="")`, "la segunda columna como stock");
      }
      if (width === 1440) {
        await waitFor(`(document.querySelector('[data-list-errors="1"]')?.innerText??"").includes("Ese nombre ya existe en este producto.")`, "nombre que ya existe");
        await fill("#list-1-name", "Redmi 14C");
      }
      await waitFor(`[...document.querySelectorAll('[data-add-variants] [id$="-sku"][id^="list-"]')].every(i=>i.value===""&&i.dataset.suggested)&&!document.querySelector('[data-list-errors]')`, "códigos automáticos");
      await noOverflow(`${tag} px add 5`);
      await evaluate(`document.querySelector('[data-add-variants] [data-variant-list]').scrollIntoView({block:"start"})`);
      await shot(`${tag}-agregar-5-a-${before}`);
      await click(`document.querySelector('[data-add-variants] [data-submit-product]')`, "Agregar 5 variantes");
      await waitText("Variantes agregadas con 5 variantes y 15 unidades en existencia.");
      await waitFor(`${panel}.querySelectorAll('[data-variant-row]').length===${before + 5}`, `${before + 5} variantes`);
      const added = last("/variants/bulk").body;
      assert.deepEqual(added.variants.map(v => [v.attributes[0].value, v.price, v.cost, v.initialStock, Boolean(v.sku)]),
        (width === 1440 ? five.map((name, i) => i === 1 ? "Redmi 14C" : name) : five).map((name, i) => [name, "25000", "9000", i + 1, true]), "the values of the first variant, copied");
      checks.push(`I-9 at ${tag} px: «Agregar variantes» to «Forros Silicona» with ${before}: the list with «Modelo»${width === 1440 ? ", a name it already has marked in its row" : ""}${width === 375 ? ", two pasted columns asked «La 2.ª columna es: Código / Stock» (code by default) and «Stock» moved them" : ""}, automatic codes shown in the empty cells, price and cost copied from a variant; 5 added (${before + 5})`);
    }
    await noRawCodes();

    // 12e. I-10 (contract 9.15): «También sirve para» at 1440 and 375 px. A forro of the Samsung A36 also fits the A37: chips with ×,
    // «Agregar modelo» with the account's models, «Crear "Samsung Galaxy A37"» with the brand on one line, «Historial», the bulk action
    // and «Sirve para» in the list when searching «A37».
    const pick = async (selector, label) => {
      try { await poll(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)); }
      catch { throw new Error(`No se cumplió: ${label} — ${await evaluate(`JSON.stringify([...document.querySelectorAll('[role="combobox"]')].map(i=>[i.id,i.value,i.getAttribute('aria-expanded'),i.disabled,document.activeElement===i]))+" "+(document.querySelector('[data-model-options]')?.outerHTML??"sin lista").slice(0,600)`)}`); } await evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`); };
    for (const width of [1440, 375]) {
      const tag = String(width);
      await viewport(width);
      const newName = width === 1440 ? "Galaxy A37" : "Galaxy A57", short = newName.slice(-3);
      const a36 = product(`Forro Samsung A36 ${tag}`, { brand: "Genérica" });
      const a36v = ["Negro", "Azul", "Rojo"].map(color => item(a36, `FA36-${tag}-${color}`, { attributes: [{ name: "Color", value: color }], price: "25000", cost: "9000", stock: 4 }));
      await go(`/dashboard/inventario?producto=${a36.id}&variante=${a36v[0].id}`);
      await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent===${JSON.stringify(a36.name)}`, "ficha del forro A36");
      await tab("Ficha");
      await waitFor(inPanel(`[data-also-fits="${a36v[0].id}"]`), "También sirve para");
      await waitText("Agrega otros modelos en los que sirve");
      // An existing model, from the account's list.
      await fill(`#add-model-${a36v[0].id}`, "iphone 14");
      await pick(`[data-model-option="${models[1].id}"]`, "iPhone 14 sugerido");
      await waitFor(inPanel(`[data-model-chip="${models[1].id}"]`), "chip iPhone 14");
      assert.deepEqual(last("/inventory/compatibilities").body.model, { modelId: models[1].id });
      await waitText("Una variante ahora sirve para Apple iPhone 14.");
      // A new one: «Crear "Samsung ${newName}"», the brand on its own line (changed and back), created and added.
      await fill(`#add-model-${a36v[0].id}`, `Samsung ${newName}`);
      await pick(`[data-model-option="create"]`, "Crear modelo");
      await waitFor(`document.querySelector('[data-create-brand]')?.value==="Samsung"&&document.querySelector('[data-create-name]')?.value===${JSON.stringify(newName)}`, "marca en una línea");
      await fill("[data-create-brand]", "Samsung");
      if (width === 375) { await noOverflow("375 px create model"); }
      await shot(`${tag}-crear-modelo`);
      await click(`document.querySelector('[data-create-confirm]')`, "Crear");
      await waitFor(`[...${panel}.querySelectorAll('[data-model-chip]')].some(c=>c.textContent.includes(${JSON.stringify(`Samsung ${newName}`)}))`, "chip nuevo");
      assert.deepEqual(last("/inventory/compatibilities").body.model, { brandName: "Samsung", modelName: newName });
      const a37 = models.find(model => model.name === newName);
      // Taking one out with ×.
      await click(inPanel(`[data-remove-model="${models[1].id}"]`), "Quitar iPhone 14");
      await waitFor(`!${panel}.querySelector('[data-model-chip="${models[1].id}"]')`, "sin iPhone 14");
      assert.equal(last("/compatibilities/remove").body.modelId, models[1].id);
      await waitText("ya no aparece como compatible con Apple iPhone 14.");
      if (width === 375) await noOverflow("375 px also fits");
      await evaluate(`${panel}.querySelector('[data-also-fits]').scrollIntoView({block:"center"})`);
      await shot(`${tag}-tambien-sirve`);
      // «Historial»: discreet, with what was added and taken out.
      await click(inPanel("[data-compat-history]"), "Historial");
      await waitFor(`document.querySelectorAll('[data-compat-history-list] li').length===3`, "historial");
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-compat-history-list] li span')].map(s=>s.textContent)`), ["Quitaste iPhone 14", `Agregaste ${newName}`, "Agregaste iPhone 14"]);
      await shot(`${tag}-historial-compatibilidad`);
      await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await waitFor(`!document.querySelector('[data-compat-history-list]')`, "historial cerrado");
      await waitFor(`${panel}.querySelector('[data-store-note]')?.textContent==="Se ve en la tienda: la encuentran por estos modelos y sus otros nombres."`, "se ve en la tienda");
      // An old PENDING one (from the old screen): «sin confirmar», out of the store until «Confirmar».
      compat.push({ itemId: a36v[0].id, modelId: models[0].id, status: "PENDING" });
      await go(`/dashboard/inventario?producto=${a36.id}&variante=${a36v[0].id}`);
      await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent===${JSON.stringify(a36.name)}`, "ficha otra vez");
      await tab("Ficha");
      await waitFor(inPanel(`[data-model-chip="${models[0].id}"][data-pending]`), "chip sin confirmar");
      assert.match(await evaluate(`${panel}.querySelector('[data-model-chip="${models[0].id}"]').textContent`), /sin confirmar\s*Confirmar$/);
      assert.equal(await evaluate(`${panel}.querySelector('[data-store-note]').textContent`), "Se ve en la tienda, salvo los modelos sin confirmar.");
      if (width === 375) await noOverflow("375 px pending model");
      await evaluate(`${panel}.querySelector('[data-also-fits]').scrollIntoView({block:"center"})`);
      await shot(`${tag}-sin-confirmar`);
      await click(inPanel(`[data-confirm-model="${models[0].id}"]`), "Confirmar");
      await waitFor(`${panel}.querySelector('[data-model-chip="${models[0].id}"]')&&!${panel}.querySelector('[data-model-chip="${models[0].id}"][data-pending]')`, "confirmado");
      assert.deepEqual(last("/inventory/compatibilities").body, { ...last("/inventory/compatibilities").body, itemIds: [a36v[0].id], model: { modelId: models[0].id } });
      await waitText("confirmado: ya se ve en la tienda.");
      assert.equal(await evaluate(`${panel}.querySelector('[data-store-note]').textContent`), "Se ve en la tienda: la encuentran por estos modelos y sus otros nombres.");
      // The bulk action: the three variants at once, one operation.
      await tab("Variantes");
      for (const v of a36v) await click(`${panel}.querySelector('[data-variant-row="${v.id}"] input[type="checkbox"]')`, v.sku);
      await click(inPanel("[data-open-bulk-compatibility]"), "Agregar compatibilidad");
      await waitFor(`document.querySelector('[data-bulk-compatibility]')`, "diálogo masivo");
      await fill("#bulk-add-model", short.toLowerCase());
      await pick(`[data-model-option="${a37.id}"]`, "modelo sugerido");
      await waitFor(`document.querySelector('[data-bulk-compatibility-save]')?.textContent===${JSON.stringify(`Agregar Samsung ${newName} a 3 variantes`)}`, "botón con el modelo");
      if (width === 375) await noOverflow("375 px bulk compatibility");
      await shot(`${tag}-compatibilidad-masiva`);
      await click(`document.querySelector('[data-bulk-compatibility-save]')`, "Agregar a 3 variantes");
      await waitText(`2 variantes ahora sirven para Samsung ${newName}. 1 ya lo tenía.`);
      assert.deepEqual(last("/inventory/compatibilities").body.itemIds, a36v.map(v => v.id));
      await waitFor(`[...${panel}.querySelectorAll('[data-row-fits]')].length===3`, "las tres variantes con su modelo");
      // «A37» in the list: the forro A36 with «Sirve para Galaxy A37».
      await go("/dashboard/inventario");
      await waitFor(`document.querySelector('[data-product-row]')`, "lista");
      await fill("#inventory-search", short);
      await waitFor(`document.querySelector('[data-product-row="${a36.id}"] [data-row-serves]')?.textContent===${JSON.stringify(`Sirve para ${newName}`)}`, "sirve para");
      if (width === 375) await noOverflow("375 px serves for");
      // The brand and the model, as the API: «Samsung A37» also finds it.
      await fill("#inventory-search", `Samsung ${short}`);
      await waitFor(`document.querySelector('[data-product-row="${a36.id}"] [data-row-serves]')?.textContent===${JSON.stringify(`Sirve para ${newName}`)}`, "sirve para con la marca");
      await evaluate(`document.querySelector('[data-product-row="${a36.id}"]').scrollIntoView({block:"center"})`);
      await shot(`${tag}-sirve-para`);
      // The bulk action from the list: every variant of the chosen products; more than 100 is said before sending.
      await click(`document.querySelector('[data-product-row="${a36.id}"] input[type="checkbox"]')`, "seleccionar el forro");
      await click(`document.querySelector('[data-open-bulk-compatibility]')`, "Agregar compatibilidad desde la lista");
      await waitFor(`document.querySelector('[data-bulk-compatibility]')&&document.querySelector('[role="dialog"]').textContent.includes("Las 3 variantes elegidas")`, "diálogo de la lista");
      await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await click(button("Quitar"), "quitar selección");
      await fill("#inventory-search", " ");
      checks.push(`I-10 at ${tag} px: «También sirve para» in the ficha: «Agregar modelo» offers the account's iPhone 14 (added, chip with ×), «Crear "Samsung ${newName}"» with the brand on one line (created and added), × takes iPhone 14 out; «Historial» lists the three steps; «Agregar compatibilidad» for the 3 selected variants is one operation (2 added, 1 already had it); searching «${short}» shows «Sirve para ${newName}» on the forro A36; the list's selection opens the same dialog; no statuses nor evidences on screen`);
      // I-14: 30 models per variant in the ficha too. With 29, the 30th goes in and the field gives way to «Máximo 30 modelos por variante»; a ficha
      // that is behind (29 here, 30 in the API) gets the API's refusal next to the field, and nothing changes.
      const crowded = item(a36, `FA36-${tag}-Lleno`, { attributes: [{ name: "Color", value: "Lleno" }], price: "25000", cost: "9000", stock: 1 });
      const extra = Array.from({ length: 31 }, (_, n) => { const model = { id: randomUUID(), name: `Lleno ${tag} M${n}`, alias: "", brand: "Motorola" }; models.push(model); return model; });
      for (const model of extra.slice(0, 29)) compat.push({ itemId: crowded.id, modelId: model.id, status: "VERIFIED" });
      await go(`/dashboard/inventario?producto=${a36.id}&variante=${crowded.id}`); await tab("Ficha"); await waitFor(inPanel(`[data-also-fits="${crowded.id}"]`), "ficha con 29 modelos");
      await fill(`#add-model-${crowded.id}`, `Lleno ${tag} M29`); await pick(`[data-model-option="${extra[29].id}"]`, "el modelo 30");
      await waitFor(inPanel(`[data-model-chip="${extra[29].id}"]`), "chip del modelo 30");
      await waitFor(`(${panel}.querySelector('[data-models-full]')?.textContent??"")==="Máximo 30 modelos por variante. Esta ya tiene 30: quita uno para agregar otro."&&!document.querySelector('#add-model-${crowded.id}')`, "aviso del tope en lugar del campo");
      await evaluate(`${panel}.querySelector('[data-models-full]').scrollIntoView({block:"center"})`); if (width === 375) await noOverflow("375 px models full"); await shot(`${tag}-tope-ficha`);
      await click(inPanel(`[data-remove-model="${extra[0].id}"]`), "Quitar uno"); await waitFor(`Boolean(document.querySelector('#add-model-${crowded.id}'))`, "el campo vuelve con 29");
      compat.push({ itemId: crowded.id, modelId: extra[30].id, status: "VERIFIED" }); // another tab added one meanwhile: 30 in the API
      await fill(`#add-model-${crowded.id}`, `Lleno ${tag} M0`); await pick(`[data-model-option="${extra[0].id}"]`, "el modelo 31");
      await waitFor(`(${panel}.querySelector('[data-models-full-failure]')?.textContent??"").includes("Máximo 30 modelos por variante. Esta variante ya tiene 30 en «También sirve para»: quita uno antes de agregar otro.")`, "rechazo del modelo 31");
      assert.equal(compat.filter(c => c.itemId === crowded.id && c.status === "VERIFIED").length, 30, "nothing written");
      await shot(`${tag}-tope-ficha-rechazo`);
      checks.push(`I-14 at ${tag} px: in the ficha the 30th model goes in, then «Máximo 30 modelos por variante» replaces the field; a ficha behind the API gets its refusal next to the field`);
    }
    // 12f. I-10b (contract 9.16): the models while creating, at 1440 and 375 px: typed in a row, the common field, a pasted column, the
    // brand that is missing, the summary and one POST; then «A37» finds the new variants.
    const chipsOf = id => evaluate(`[...document.querySelectorAll('[data-models-field="${id}"] [data-form-model]')].map(c=>[c.dataset.formModel,c.dataset.state])`);
    const summaryOf = () => evaluate(`(document.querySelector('[data-models-summary]')?.innerText??"").replace(/\\s+/g," ").trim()`);
    const key = async (name, windowsVirtualKeyCode) => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode, ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); };
    for (const width of [1440, 375]) {
      const tag = String(width), n = width === 1440 ? "71" : "72", newName = `Forro Suave ${tag}`;
      await viewport(width);
      await go("/dashboard/inventario");
      await waitFor(`document.querySelector('[data-product-row]')`, `lista ${tag}`);
      await click(`document.querySelector('[data-new-product-open]')`, "Agregar producto");
      await waitFor(`document.querySelector('[data-new-product] [data-variant-list]')`, "lista de variantes");
      await fill("#new-product-name", newName); await fill("#common-price", "20000");
      // Typed in a row: one of the account, and a new one (its brand is the first word, on its own line; Enter creates it and does not send the form).
      await fill("#list-0-name", "A36"); await fill("#list-1-name", "A56");
      await fill("#list-0-models", "iphone 14");
      await pick(`[data-model-option="${models[1].id}"]`, "iPhone 14 en la fila");
      await waitFor(`document.querySelector('[data-models-field="list-0-models"] [data-form-model="Apple iPhone 14"][data-state="known"]')`, "chip de la fila");
      await fill("#list-0-models", `Samsung S${n}`);
      await waitFor(`document.querySelector('[data-model-option="create"]')`, "crear en la fila");
      await evaluate(`document.querySelector('[data-list-row="0"]').scrollIntoView({block:"center"})`);
      if (width === 375) await noOverflow("375 px models of a row");
      await shot(`${tag}-modelos-en-la-fila`);
      await evaluate(`document.querySelector('#list-0-models').focus()`); await key("Enter", 13);
      await waitFor(`document.querySelector('[data-create-brand]')?.value==="Samsung"&&document.querySelector('[data-create-name]')?.value==="S${n}"`, "marca de la primera palabra");
      await evaluate(`document.querySelector('[data-create-name]').focus()`); await key("Enter", 13);
      await waitFor(`document.querySelector('[data-models-field="list-0-models"] [data-form-model="Samsung S${n}"][data-state="new"]')`, "modelo nuevo en la fila");
      assert.equal(mutations.filter(m => m.path.endsWith("/products/quick") && m.body.product?.name === newName).length, 0, "Enter creates the chip, it does not send");
      // Escape closes the suggestions, not the form.
      await fill("#list-1-models", "iphone"); await waitFor(`document.querySelector('[data-model-option]')`, "sugerencias");
      await evaluate(`document.querySelector('#list-1-models').focus()`); await key("Escape", 27);
      await waitFor(`!document.querySelector('[data-model-options]')&&document.querySelector('[data-new-product]')`, "Escape cierra solo la lista");
      await fill("#list-1-models", " ");
      // The common field: the same new model again (counts once in the first row) and the other iPhone.
      await fill("#common-models", "iphone 13 pro");
      await pick(`[data-model-option="${models[0].id}"]`, "iPhone 13 Pro para todas");
      assert.equal(await paste("#common-models", `sámsung s${n}, Samsung S${n}`), false, "a list pasted in the field makes chips");
      await waitFor(`document.querySelectorAll('[data-models-field="common-models"] [data-form-model]').length===2&&!document.querySelector('[data-state="checking"]')`, "dos modelos para todas");
      assert.equal(await summaryOf(), `También sirve para: 5 compatibilidades con 3 modelos. Modelo nuevo: Samsung S${n}.`);
      await evaluate(`document.querySelector('[data-common-values]').scrollIntoView({block:"center"})`);
      await shot(`${tag}-para-todas`);
      // More than 30 models per variant (10 before I-14), counting the common ones: said under the field and in each row over it; nothing can be saved.
      // Once they are checked (until then a chip may change its key under the click), and one at a time.
      const dropModels = async (field, button) => { await waitFor(`!document.querySelector('[data-models-field="${field}"] [data-state="checking"]')`, "modelos comprobados"); for (let i = 0; i < 29; i++) { const count = await evaluate(`document.querySelectorAll('[data-models-field="${field}"] [data-drop-model]').length`);
        await click(`document.querySelector('[data-models-field="${field}"] ${button}')`, "quitar"); await waitFor(`document.querySelectorAll('[data-models-field="${field}"] [data-drop-model]').length===${count - 1}`, "modelo quitado"); } };
      await paste("#list-1-models", Array.from({ length: 29 }, (_, i) => `Tope M${i}`).join(", "));
      await waitFor(`(document.querySelector('[data-list-errors="1"]')?.innerText??"").includes("Máximo 30 modelos por variante: son 31, contando los que van para todas. Quita 1.")&&!document.querySelector('[data-list-errors="0"]')`, "tope en la fila");
      await evaluate(`document.querySelector('[data-list-row="1"]').scrollIntoView({block:"center"})`);
      await shot(`${tag}-tope-de-modelos`);
      await dropModels("list-1-models", "[data-drop-model]");
      await paste("#common-models", Array.from({ length: 29 }, (_, i) => `Tope M${i}`).join(", "));
      await waitFor(`document.querySelector('[data-for-all-problem]')?.innerText==="Máximo 30 modelos por variante: son 31. Quita 1."`, "tope en el campo común");
      await dropModels("common-models", "li:last-child [data-drop-model]");
      await waitFor(`!document.querySelector('[data-for-all-problem]')&&document.querySelectorAll('[data-models-field="common-models"] [data-form-model]').length===2`, "campo común como antes");
      // Pasted from Excel: name, stock and models separated by comma. The columns are asked as in I-9.
      await paste("#list-2-name", [`A16\t3\tSamsung S${n}, Motorola G${n}`, `A26\t2\tmotorola g${n}; X${n}`, "A06\t1\t"].join("\r\n"));
      await waitFor(`document.querySelectorAll('[data-list-row]').length===5&&document.querySelector('[data-paste-column="3"] [data-column-as="models"]')?.getAttribute('aria-pressed')==="true"`, "tercera columna: modelos");
      await click(`document.querySelector('[data-paste-column="2"] [data-column-as="initialStock"]')`, "2.ª columna: Stock");
      await waitFor(`document.querySelector('#list-2-initialStock').value==="3"&&document.querySelector('#list-2-sku').value===""&&!document.querySelector('[data-state="checking"]')`, "stock y modelos en su sitio");
      assert.deepEqual([await chipsOf("list-2-models"), await chipsOf("list-3-models"), await chipsOf("list-4-models")],
        [[[`Samsung S${n}`, "new"], [`Motorola G${n}`, "new"]], [[`Motorola G${n}`, "new"], [`X${n}`, "noBrand"]], []]);
      await fill("#common-cost", "8000");
      await waitFor(`(document.querySelector('[data-list-errors="3"]')?.innerText??"").includes("Escribe la marca de «X${n}».")`, "falta la marca");
      if (width === 375) await noOverflow("375 px pasted models");
      await evaluate(`document.querySelector('[data-paste-column="2"]').scrollIntoView({block:"end"})`);
      await shot(`${tag}-pegar-modelos`);
      await click(`document.querySelector('[data-models-field="list-3-models"] [data-state="noBrand"] [data-edit-model]')`, "escribir la marca");
      await fill("[data-create-brand]", "Xiaomi");
      await click(`document.querySelector('[data-create-confirm]')`, "Guardar");
      await waitFor(`document.querySelector('[data-models-field="list-3-models"] [data-form-model="Xiaomi X${n}"][data-state="new"]')&&!document.querySelector('[data-list-errors]')`, "marca escrita");
      await waitFor(`[...document.querySelectorAll('[data-new-product] [id$="-sku"][id^="list-"]')].every(i=>i.dataset.suggested)`, "códigos automáticos");
      const said = await summaryOf();
      assert.ok(said.startsWith("También sirve para: 14 compatibilidades con 5 modelos. 3 modelos nuevos: "), said);
      await noOverflow(`${tag} px summary`);
      await evaluate(`document.querySelector('[data-quick-summary]').scrollIntoView({block:"end"})`);
      await shot(`${tag}-resumen-compatibilidades`);
      await evaluate(`document.querySelector('[data-variant-list]').scrollIntoView({block:"start"})`);
      await shot(`${tag}-lista-con-modelos`);
      const modelsBefore = models.length;
      await click(`document.querySelector('[data-submit-product]')`, "Crear producto con 5 variantes");
      await waitText("Producto creado con 5 variantes y 6 unidades en existencia. Quedaron 14 compatibilidades en «También sirve para».");
      const sent = last("/products/quick").body;
      assert.equal(sent.compatibleModelsForAll.length, 2);
      assert.deepEqual(sent.variants.map(v => v.compatibleModels?.length ?? 0), [2, 0, 2, 2, 0]);
      assert.deepEqual(sent.variants[3].compatibleModels[1], { brandName: "Xiaomi", modelName: `X${n}` });
      assert.equal(mutations.filter(m => m.path.endsWith("/inventory/compatibilities") && JSON.stringify(m.body).includes(`X${n}`)).length, 0, "one operation: no other write");
      assert.equal(models.length, modelsBefore + 3, "three new models, once each");
      await go("/dashboard/inventario");
      await waitFor(`document.querySelector('[data-product-row]')`, "lista");
      await fill("#inventory-search", `G${n}`);
      await waitFor(`(document.querySelector('[data-product-row] [data-row-serves]')?.textContent??"").toLowerCase()==="sirve para g${n}"`, "la búsqueda las encuentra");
      await fill("#inventory-search", " ");
      // «Agregar variantes»: the same column and the common field.
      const target = products.find(p => p.name === newName);
      await go(`/dashboard/inventario?producto=${target.id}`);
      await waitFor(`${panel}?.querySelector('#inventory-product-title')?.textContent===${JSON.stringify(newName)}`, "ficha");
      await click(inPanel("[data-add-variant]"), "Agregar variantes");
      await waitFor(`document.querySelector('[data-add-variants] #list-0-models')&&document.querySelector('[data-add-variants] #common-models')`, "columna y campo común");
      await paste("#list-0-name", `S24\tapple iphone 14, Samsung S${n}\nS25\tiPhone 14`);
      await waitFor(`document.querySelectorAll('[data-add-variants] [data-state="known"]').length===3&&document.querySelector('[data-paste-column="2"] [data-column-as="models"]')?.getAttribute('aria-pressed')==="true"`, "todos de la cuenta");
      assert.equal(await summaryOf(), "También sirve para: 3 compatibilidades con 2 modelos que ya tienes.");
      await waitFor(`[...document.querySelectorAll('[data-add-variants] [id$="-sku"][id^="list-"]')].every(i=>i.dataset.suggested)`, "códigos automáticos");
      await click(`document.querySelector('[data-add-variants] [data-submit-product]')`, "Agregar 2 variantes");
      await waitText("Variantes agregadas con 2 variantes");
      assert.deepEqual(last("/variants/bulk").body.variants.map(v => v.compatibleModels.map(m => m.modelId === models[1].id)), [[true, false], [true]]);
      checks.push(`I-10b at ${tag} px: «También sirve para» in the list: one of the account and «Crear "Samsung S${n}"» typed in a row (Enter and Escape stay in the field); «Todas sirven también para» with a pasted list; three columns pasted (name, stock, models) with «La 2.ª / 3.ª columna es»; a model without brand is marked in its row and gets it from its chip; the summary says 14 compatibilities and the 3 new models; one POST creates everything and the search finds it; «Agregar variantes» recognises the pasted models of the account`);
    }
    await noRawCodes();
    const screen = await text();
    for (const word of ["Pendiente", "Verificada", "Retirada", "Rechazada", "evidencia", "COMPATIBILITY_"]) assert.ok(!screen.includes(word), `no ${word} on screen`);

    // 13. I-11: the sheet of before is gone; its address is not found and the one of the batches goes to «Importar / Exportar».
    assert.equal(await evaluate("fetch('/dashboard/inventario/hoja').then(r=>r.status)"), 404);
    assert.equal(await evaluate("fetch('/dashboard/inventario/lotes').then(r=>new URL(r.url).pathname)"), "/dashboard/inventario/importar");
    checks.push("/dashboard/inventario/hoja is a 404 and /dashboard/inventario/lotes goes to «Importar / Exportar»");

    // 14. An API without GET /inventory/summary: the figures hide; the rest works.
    summaryDown = true;
    await viewport(1440);
    await go("/dashboard/inventario");
    await waitFor(`document.querySelector('[data-product-row]')`, "lista sin cifras");
    await new Promise(r => setTimeout(r, 500));
    assert.equal(await evaluate(`Boolean(document.querySelector('[aria-labelledby="inventory-figures"]'))`), false, "no figures and no endless skeleton");
    checks.push("An API without GET /inventory/summary: the figures hide instead of loading forever; the list works");

    await noRawCodes();
    assert.deepEqual(unknown, [], "every request was expected");
    assert.ok(mutations.filter(m => !m.path.endsWith("/movements") && !m.path.endsWith("/skus/suggest") && !m.path.endsWith("/device-models/resolve")).every(m => m.body.operationId && m.body.requestId), "v2 writes carry operationId and requestId");
  });
  console.log(JSON.stringify({ success: true, checks, productionAccess: false }, null, 2));
} catch (error) {
  console.log(JSON.stringify({ success: false, error: error instanceof Error ? error.message.slice(0, 2500) : String(error) }, null, 2));
  process.exitCode = 1;
}
