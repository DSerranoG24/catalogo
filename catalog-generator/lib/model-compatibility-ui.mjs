// Inventario I-10c (docs/inventory-v2-contract.md, 9.17): «Compatibilidades por modelo». Pure rules of the screen: the candidates, what
// will be added to each variant, the batches of 100 with their own idempotency key, and the plan kept to resume it.
import { COMPATIBILITY_MAX, parseCompatibleModels } from "./item-compatibilities-ui.mjs";
import { MODELS_MAX } from "./quick-models-ui.mjs";

const invalid = what => { throw new Error(`No se pudo validar ${what}.`); };
const text = value => typeof value === "string";
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const int = value => Number.isSafeInteger(value);

/** The query of GET /inventory/compatibilities/candidates for a model by id or by brand and name. `having` (I-10d): the variants that have it. */
export const candidatesPath = (model, page, having = false) => `/inventory/compatibilities/candidates?${new URLSearchParams({ ...model, page: String(page), ...(having ? { having: "true" } : {}) })}`;
export function parseCandidates(value) {
  const result = value?.result;
  if (!object(result) || !object(result.model) || !text(result.model.name) || !text(result.model.brand) || !Array.isArray(result.variants) || !int(result.total) || typeof result.hasMore !== "boolean") invalid("la lista de variantes");
  return {
    model: { modelId: text(result.model.modelId) ? result.model.modelId : null, name: result.model.name, brand: result.model.brand }, total: result.total, hasMore: result.hasMore,
    variants: result.variants.map(raw => {
      if (!object(raw) || !text(raw.id) || !text(raw.name) || !text(raw.sku) || !object(raw.product) || !text(raw.product.id) || !text(raw.product.name) || !Array.isArray(raw.attributes) || !Array.isArray(raw.reasons)) invalid("una variante");
      const value = raw.attributes.filter(pair => object(pair) && text(pair.value)).map(pair => pair.value).join(" · ");
      return { id: raw.id, label: value || raw.name, sku: raw.sku, productId: raw.product.id, productName: raw.product.name, archived: raw.product.archived === true, category: object(raw.category) && text(raw.category.id) && text(raw.category.name) ? { id: raw.category.id, name: raw.category.name } : null,
        reasons: raw.reasons.filter(reason => Object.hasOwn(REASONS, reason)), models: parseCompatibleModels(raw.compatibleModels) };
    }),
  };
}
/** Why a variant is in the list. */
export const REASONS = { NAME: "nombre", NAME_5G: "nombre (5G)", COMPATIBLE: "ya compatible" };
/** «A36 5G» for the A36, only by its name: it may be another phone, so it starts unticked (owner's decision of 14/12/2026). */
export const doubtful = row => row.reasons.length === 1 && row.reasons[0] === "NAME_5G";
/** The pages put together, each variant once (a product added meanwhile may move the pages). */
export const mergeCandidates = (list, added) => { const seen = new Set(list.map(row => row.id)); return [...list, ...added.filter(row => !seen.has(row.id) && seen.add(row.id))]; };
/** The variants by product, in the order of the API. */
export function groupByProduct(rows) {
  const groups = new Map();
  for (const row of rows) { const group = groups.get(row.productId) ?? { id: row.productId, name: row.productName, archived: row.archived, category: row.category, rows: [] }; group.rows.push(row); groups.set(row.productId, group); }
  return [...groups.values()];
}
/** The categories of the list; «none» when some product has none. */
export function categoriesOf(rows) {
  const found = new Map();
  for (const row of rows) found.set(row.category?.id ?? "none", row.category?.name ?? "Sin categoría");
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => Number(a.id === "none") - Number(b.id === "none") || a.name.localeCompare(b.name, "es"));
}
export const filterRows = (rows, productId, categoryId) => rows.filter(row => (!productId || row.productId === productId) && (!categoryId || (row.category?.id ?? "none") === categoryId));

/**
 * What adding these models does to a variant: the ones it already has (confirmed: a «sin confirmar» one is confirmed by adding it) are not
 * sent; if the rest would pass MODELS_MAX (30), the whole variant stays out.
 */
export function rowState(row, models, own = null) {
  const has = key => row.models.find(model => model.modelId === key);
  // I-12: a variant that is already of a model (by its name) does not get it.
  const mine = models.filter(model => own?.get(model.key)?.has(row.id)), rest = models.filter(model => !mine.includes(model));
  const missing = rest.filter(model => !has(model.key) || has(model.key).pending), total = row.models.length + missing.filter(model => !has(model.key)).length;
  return { missing, has: rest.filter(model => !missing.includes(model)), own: mine, overLimit: total > MODELS_MAX, total };
}
const some = (count, one, many) => count === 1 ? `1 ${one}` : `${count} ${many}`;
const productsOf = rows => new Set(rows.map(row => row.productId)).size;
/** Per model: to how many variants and products it goes, and how many already had it; and the variants left out by the limit. */
export function applySummary(chosen, models, own = null) {
  const states = chosen.map(row => ({ row, state: rowState(row, models, own) })), fit = states.filter(({ state }) => !state.overLimit);
  return {
    models: models.map(model => { const to = fit.filter(({ state }) => state.missing.includes(model)).map(({ row }) => row);
      return { model, rows: to, products: productsOf(to), already: states.filter(({ state }) => state.has.includes(model)).length, own: states.filter(({ state }) => state.own.includes(model)).length }; }),
    overLimit: states.filter(({ state }) => state.overLimit).map(({ row }) => row),
  };
}
const had = (count, tense) => count ? ` ${count} ya lo ${tense === "past" ? (count === 1 ? "tenía" : "tenían") : (count === 1 ? "tiene" : "tienen")}.` : "";
/** «Se agregará Samsung A37 a 34 variantes de 6 productos. 3 ya lo tienen.» */
export const summaryLine = entry => entry.rows.length ? `Se agregará ${entry.model.label} a ${some(entry.rows.length, "variante", "variantes")} de ${some(entry.products, "producto", "productos")}.${had(entry.already)}${ownText(entry.own)}`
  : `No hay variantes a las que agregar ${entry.model.label}.${had(entry.already)}${ownText(entry.own)}`;
/** I-12: «2 ya son de ese modelo: no se les agrega.» */
const ownText = (count, past = false) => count ? ` ${count} ya ${past ? (count === 1 ? "era" : "eran") : (count === 1 ? "es" : "son")} de ese modelo: no se ${count === 1 ? "le" : "les"} ${past ? "agregó" : "agrega"}.` : "";

/**
 * I-12 (contract 9.21): which of the listed variants are already of each model to add, by their name (the rule lives in the API). Only the
 * models the API can look up: known or with brand and model.
 */
export const OWN_CHECK_MAX = 2000;
export const ownCheckBody = (rows, models) => ({ itemIds: rows.slice(0, OWN_CHECK_MAX).map(row => row.id), models: models.filter(model => model.model).map(model => model.model) });
export function parseOwnCheck(value, models) {
  const result = value?.result, asked = models.filter(model => model.model);
  if (!object(result) || !Array.isArray(result.models) || result.models.length !== asked.length) invalid("la comprobación de modelos");
  return new Map(asked.map((model, index) => { const entry = result.models[index]; if (!object(entry) || !Array.isArray(entry.itemIds)) invalid("la comprobación de modelos"); return [model.key, new Set(entry.itemIds.filter(text))]; }));
}
/** I-12: the compatibilities with the model of their own variant, today (GET /inventory/compatibilities/own-model). */
export const OWN_MODEL_PATH = "/inventory/compatibilities/own-model";
export function parseOwnModels(value) {
  const result = value?.result;
  if (!object(result) || !int(result.total) || !Array.isArray(result.models)) invalid("las compatibilidades con su propio modelo");
  return { total: result.total, models: result.models.map(entry => {
    if (!object(entry) || !text(entry.modelId) || !text(entry.label) || !Array.isArray(entry.variants)) invalid("un modelo");
    return { modelId: entry.modelId, label: entry.label, rows: entry.variants.map(raw => {
      if (!object(raw) || !text(raw.id) || !text(raw.name) || !object(raw.product) || !text(raw.product.id) || !text(raw.product.name)) invalid("una variante");
      return { id: raw.id, label: raw.name, sku: text(raw.sku) ? raw.sku : "", productId: raw.product.id, productName: raw.product.name };
    }) };
  }) };
}
export const ownModelsLine = total => total === 1 ? "1 variante tiene su propio modelo en «También sirve para»." : `${total} variantes tienen su propio modelo en «También sirve para».`;
/** I-12: the plan that takes each model out of its own variants, as «Quitar un modelo» (version 2), one model after the other. */
export function makeOwnModelPlan({ base, account, models }) {
  const plan = makePlan({ base, account, source: "su propio modelo", summary: { models: models.map(entry => ({ model: { model: { modelId: entry.modelId }, label: entry.label }, rows: entry.rows, already: 0 })), overLimit: [] } });
  return { ...plan, version: 2 };
}
export const overLimitText = (count, past = false) => `${past ? some(count, "variante quedó", "variantes quedaron") : some(count, "variante queda", "variantes quedan")} fuera: con esto ${count === 1 ? "pasaría" : "pasarían"} de ${MODELS_MAX} modelos en «También sirve para». Máximo ${MODELS_MAX} modelos por variante.`;

/**
 * The key of each batch comes from one key for the whole action: the same batch always sends the same one, also after reloading, so a batch
 * whose answer was lost is not applied twice.
 */
export function batchKey(base, index) {
  if (!/^[0-9a-f-]{36}$/i.test(base) || !int(index) || index < 0 || index > 0xffff) invalid("la operación");
  return base.slice(0, -4).toLowerCase() + index.toString(16).padStart(4, "0");
}
/** One batch per model and 100 variants, in order. `names` describes the variants for the result. */
export function makePlan({ base, account, source, summary }) {
  const batches = [], names = {};
  for (const entry of summary.models) for (let start = 0; start < entry.rows.length; start += COMPATIBILITY_MAX) batches.push({ key: batchKey(base, batches.length), model: entry.model.model, label: entry.model.label, itemIds: entry.rows.slice(start, start + COMPATIBILITY_MAX).map(row => row.id) });
  for (const row of [...summary.models.flatMap(entry => entry.rows), ...summary.overLimit]) names[row.id] = [row.label, row.productId, row.productName];
  return { version: 1, account, source, batches, names, done: [], already: Object.fromEntries(summary.models.map(entry => [entry.model.label, entry.already])), left: summary.overLimit.map(row => row.id) };
}
/**
 * I-10d: the plan to take one model out of the chosen variants, in the same batches. Version 2: a page open with the previous panel, which only
 * adds, does not take it as its own.
 */
export function makeRemovalPlan({ base, account, source, modelId, rows }) {
  const plan = makePlan({ base, account, source, summary: { models: [{ model: { model: { modelId }, label: source }, rows, already: 0 }], overLimit: [] } });
  return { ...plan, version: 2 };
}
export const removes = plan => plan.version === 2;
export const removalBody = batch => ({ operationId: batch.key, itemIds: batch.itemIds, modelId: batch.model.modelId });
/** The answer of a batch of POST /inventory/compatibilities/remove. */
export function parseRemoval(value) {
  const result = value?.result?.result;
  if (!object(result) || !int(result.removed) || !Array.isArray(result.notThere)) invalid("la respuesta");
  const notThere = result.notThere.filter(text);
  return { added: result.removed, already: notThere.length, overLimit: [], created: false, notThere };
}
/** «Se quitará Samsung A37 de 34 variantes de 6 productos.» */
export const removalLine = (label, rows) => rows.length ? `Se quitará ${label} de ${some(rows.length, "variante", "variantes")} de ${some(productsOf(rows), "producto", "productos")}.` : "No hay variantes marcadas.";
export const removedLine = entry => `${entry.added ? `Se quitó ${entry.label} de ${some(entry.added, "variante", "variantes")} de ${some(entry.products, "producto", "productos")}.` : `${entry.label} no se quitó de ninguna variante.`}${entry.already ? ` ${entry.already} ya no lo ${entry.already === 1 ? "tenía" : "tenían"}.` : ""}`;

export const batchBody = batch => ({ operationId: batch.key, itemIds: batch.itemIds, model: batch.model, skipOverLimit: true });
export const planSize = plan => plan.batches.reduce((total, batch) => total + batch.itemIds.length, 0);
export const planDone = plan => plan.batches.slice(0, plan.done.length).reduce((total, batch) => total + batch.itemIds.length, 0);
export const finished = plan => plan.done.length >= plan.batches.length;
/** The answer of a batch (POST /inventory/compatibilities with skipOverLimit). */
export function parseBatch(value) {
  const result = value?.result?.result;
  if (!object(result) || !int(result.added) || !int(result.alreadyThere) || !Array.isArray(result.overLimit)) invalid("la respuesta");
  return { added: result.added, already: result.alreadyThere, overLimit: result.overLimit.filter(text), created: result.created?.model === true, ownModel: Array.isArray(result.ownModel) ? result.ownModel.filter(text) : [] };
}
/** The plan with one more batch done. */
export const withBatch = (plan, answer) => ({ ...plan, done: [...plan.done, answer] });
/** What was done: per model and per product, and the variants left out. */
export function planResult(plan) {
  const labels = [...new Set([...Object.keys(plan.already), ...plan.batches.map(batch => batch.label)])], products = new Map(), left = new Set(plan.left);
  const models = labels.map(label => {
    const entry = { label, added: 0, already: plan.already[label] ?? 0, own: 0, products: new Set(), created: false };
    plan.batches.forEach((batch, index) => {
      const answer = plan.done[index];
      if (!answer || batch.label !== label) return;
      const out = new Set(answer.overLimit), gone = new Set([...(answer.notThere ?? []), ...(answer.ownModel ?? [])]);
      entry.added += answer.added; entry.already += answer.already; entry.own += answer.ownModel?.length ?? 0; entry.created ||= answer.created;
      for (const id of batch.itemIds) { if (out.has(id)) { left.add(id); continue; } if (gone.has(id)) continue;
        const [, productId, productName] = plan.names[id]; entry.products.add(productId);
        const product = products.get(productId) ?? { id: productId, name: productName, variants: new Set() }; product.variants.add(id); products.set(productId, product); }
    });
    return { ...entry, products: entry.products.size };
  });
  return { models, products: [...products.values()].map(product => ({ id: product.id, name: product.name, variants: product.variants.size })), left: [...left].map(id => ({ id, label: plan.names[id]?.[0] ?? "", productName: plan.names[id]?.[2] ?? "" })) };
}
export const resultLine = entry => `${entry.added ? `Se agregó ${entry.label} a ${some(entry.added, "variante", "variantes")} de ${some(entry.products, "producto", "productos")}.` : `${entry.label} no se agregó a ninguna variante.`}${had(entry.already, "past")}${ownText(entry.own, true)}${entry.created ? " Es un modelo nuevo." : ""}`;

const STORE = "catalogo-model-compatibility-v1";
/** The unfinished plan of this account in this tab (ids and product names only), or null. */
export function readPlan(storage, account) {
  try {
    const plan = JSON.parse(storage.getItem(STORE) ?? "null");
    const ok = object(plan) && (plan.version === 1 || plan.version === 2) && plan.account === account && text(plan.source) && Array.isArray(plan.batches) && Array.isArray(plan.done) && Array.isArray(plan.left) && object(plan.names) && object(plan.already) && !finished(plan)
      && plan.batches.every(batch => object(batch) && text(batch.key) && text(batch.label) && object(batch.model) && Array.isArray(batch.itemIds) && batch.itemIds.every(id => Array.isArray(plan.names[id])));
    return ok ? plan : null;
  } catch { return null; }
}
/** Kept after every batch; taken out when it ends. Without room or permission the action still works, it just cannot survive a reload. */
export function keepPlan(storage, plan) { try { if (!plan || finished(plan)) storage.removeItem(STORE); else storage.setItem(STORE, JSON.stringify(plan)); } catch { /* see above */ } }
