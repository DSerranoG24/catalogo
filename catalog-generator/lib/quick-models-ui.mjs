// Inventario I-10b (docs/inventory-v2-contract.md, 9.16): «También sirve para» in «Nuevo producto» and «Agregar variantes». Pure rules of
// the models of a row and of «Todas sirven también para». A model of the form is known (it is in the account), new (the creation will
// make it), without brand (one word: the owner writes the brand) or being checked against the account's models.
import { createBody, modelLabel } from "./item-compatibilities-ui.mjs";

/** The API's VARIANT_MODELS_MAX: models per variant, its own and those for all together. */
export const MODELS_MAX = 10;
/** The API's RESOLVE_NAMES_MAX: names per request. */
export const RESOLVE_MAX = 200;

/** As the API compares names: without capitals, accents nor repeated spaces. Signs count («S20» is not «S20+»). */
export const foldName = text => String(text ?? "").normalize("NFD").replace(/\p{Mn}/gu, "").trim().replace(/\s+/g, " ").toLowerCase();
const clean = text => String(text ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().replace(/\s+/g, " ");
/** «Samsung A37, iPhone 13» (commas, semicolons or lines) → the names, without repeats. */
export function splitModelNames(text) {
  const seen = new Set(), names = [];
  for (const raw of String(text ?? "").split(/[,;\r\n\t]/)) {
    const name = clean(raw).slice(0, 160).trim();
    if (name && !seen.has(foldName(name))) { seen.add(foldName(name)); names.push(name); }
  }
  return names;
}
export const isModelList = text => /[,;\r\n\t]/.test(String(text ?? "").trim());

export const knownModel = model => ({ key: model.modelId, label: modelLabel(model), state: "known", model: { modelId: model.modelId }, text: "", named: null });
/** A brand and a model by name. Without a brand it waits for the owner («noBrand»). */
export function namedModel(brand, model, state = "new") {
  const body = createBody(brand, model);
  if (!body) return { key: `?|${foldName(model)}`, label: clean(model), state: "noBrand", model: null, text: clean(model), named: null };
  return { key: `${foldName(body.brandName)}|${foldName(body.modelName)}`, label: `${body.brandName} ${body.modelName}`, state, model: body, text: `${body.brandName} ${body.modelName}`, named: body };
}
/** What «Agregar modelo» gives: one of the account, or «Crear» (checked: with another brand it may exist). */
export const pickedModel = picked => "modelId" in picked.model ? { key: picked.model.modelId, label: picked.label, state: "known", model: picked.model, text: "", named: null } : namedModel(picked.model.brandName, picked.model.modelName, "checking");
/** The names of a pasted cell, to be checked against the account's models. */
export const pastedModels = text => splitModelNames(text).map(name => ({ key: `~${foldName(name)}`, label: name, state: "checking", model: null, text: name, named: null }));

/** Models added to a list, each once. */
export function addModels(list, added) {
  const keys = new Set(list.map(model => model.key)), next = [...list];
  for (const model of added) if (!keys.has(model.key)) { keys.add(model.key); next.push(model); }
  return next;
}
/** Without the model of a chip. While it is checked its key changes: `was` is the earlier one, so a click at that moment also counts. */
export const dropModel = (list, key) => list.filter(model => model.key !== key && model.was !== key);
/** A corrected model (its brand, for example) in the place of the earlier one. */
export const replaceModel = (list, key, model) => list.some(entry => entry.key === key) ? addModels([], list.map(entry => entry.key === key ? model : entry)) : list;

/** The texts still to be checked, each once. */
export function textsToCheck(lists) {
  const texts = new Map();
  for (const list of lists) for (const model of list) if (model.state === "checking" && !texts.has(foldName(model.text))) texts.set(foldName(model.text), model.text);
  return [...texts.values()];
}
/** POST /inventory/device-models/resolve → by text: the model of the account, or what would be created. */
export function parseResolvedModels(value, texts) {
  const rows = value?.result?.rows;
  if (!Array.isArray(rows) || rows.length !== texts.length || !rows.every(row => row && typeof row.name === "string" && typeof row.proposal?.brand === "string" && typeof row.proposal.model === "string"
    && (row.model === null || (typeof row.model?.modelId === "string" && typeof row.model.name === "string" && typeof row.model.brand === "string")))) throw new Error("No se pudieron validar los modelos.");
  return new Map(texts.map((text, index) => [foldName(text), { model: rows[index].model, proposal: rows[index].proposal }]));
}
/** Without an answer: the first word is the brand, as the API. The creation does not duplicate a model that exists. */
export function localProposal(text) {
  const words = clean(text).split(" ").filter(Boolean);
  return words.length > 1 ? { brand: words[0], model: words.slice(1).join(" ") } : { brand: "", model: words.join(" ") };
}
/** The answers on a list: a model of the account, the one the owner named, or the proposal. What was not asked stays. */
export function applyResolved(list, answers) {
  if (!list.some(model => model.state === "checking" && answers.has(foldName(model.text)))) return list;
  return addModels([], list.map(model => {
    const answer = model.state === "checking" ? answers.get(foldName(model.text)) : undefined;
    if (!answer) return model;
    const found = answer.model ? knownModel(answer.model) : model.named ? namedModel(model.named.brandName, model.named.modelName) : namedModel(answer.proposal.brand, answer.proposal.model);
    return found.key === model.key ? found : { ...found, was: model.key };
  }));
}

/** What is missing in the models of a row (with the ones for all), or null. */
export function modelsProblem(own, forAll = []) {
  const noBrand = own.find(model => model.state === "noBrand");
  if (noBrand) return `Escribe la marca de «${noBrand.label}».`;
  const total = addModels(own, forAll).length;
  if (total > MODELS_MAX) return `Son ${total} modelos${forAll.length ? ", contando los que van para todas," : ""} y el máximo es ${MODELS_MAX} por variante: quita ${total - MODELS_MAX}.`;
  return null;
}
/** The models as the API takes them. */
export const modelsBody = list => list.filter(model => model.model).map(model => model.model);
/** What the creation will make (written as the first row that has it, like the API): compatibilities (row and common, the same model once), different models and the new ones. */
export function modelsSummary(rows, forAll = []) {
  const models = new Map(); let added = 0;
  for (const own of rows) for (const model of addModels(own, forAll)) { added++; if (!models.has(model.key)) models.set(model.key, model); }
  return { added, models: models.size, created: [...models.values()].filter(model => model.state === "new").map(model => model.label), checking: [...models.values()].some(model => model.state === "checking") };
}
const some = (count, one, many) => count === 1 ? `1 ${one}` : `${count} ${many}`;
export const modelsSummaryText = summary => summary.added ? `${some(summary.added, "compatibilidad", "compatibilidades")} con ${some(summary.models, "modelo", "modelos")}${summary.checking ? " (comprobando…)" : summary.created.length ? "" : " que ya tienes"}.` : "";
export const newModelsText = created => created.length ? `${created.length === 1 ? "Modelo nuevo" : `${created.length} modelos nuevos`}: ${created.join(", ")}.` : "";
