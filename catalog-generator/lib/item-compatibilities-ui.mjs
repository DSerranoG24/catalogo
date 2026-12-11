// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para». Pure rules and reply validators of the panel.
// The owner never sees statuses nor evidences: a model is in the list of a variant or it is not. Only an old PENDING one (from the
// old screen) is marked «sin confirmar», with «Confirmar»: the store shows only the confirmed ones.

const invalid = what => { throw new Error(`No se pudo validar ${what}.`); };
const text = value => typeof value === "string";
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const int = value => Number.isSafeInteger(value);

/** At most 100 variants per operation (the API refuses 101 with COMPATIBILITY_LIMIT). */
export const COMPATIBILITY_MAX = 100;

const parseModel = raw => object(raw) && text(raw.modelId) && text(raw.name) ? { modelId: raw.modelId, name: raw.name, brand: text(raw.brand) ? raw.brand : "", pending: raw.pending === true } : null;
/** The compatible models of a variant; [] with an API before I-10. */
export const parseCompatibleModels = raw => Array.isArray(raw) ? raw.map(parseModel).filter(Boolean) : [];
/** The names of the models the search found it by («sirve para A37»); [] without a search or before I-10. */
export const parseMatchedModels = raw => Array.isArray(raw) ? raw.filter(text) : [];

/** «Samsung A37»: the brand goes first unless the name already has it («Samsung Galaxy A37» stays). */
export function modelLabel(model) {
  const name = model.name.trim(), brand = model.brand.trim();
  if (!brand || name.toLocaleLowerCase("es").startsWith(brand.toLocaleLowerCase("es"))) return name;
  return `${brand} ${name}`;
}
/** «Sirve para A37» / «Sirve para A37 y A57» / «Sirve para A37, A57 y A16». Empty without models. */
export function servesForText(names) {
  const unique = [...new Set(names)];
  if (!unique.length) return "";
  if (unique.length === 1) return `Sirve para ${unique[0]}`;
  return `Sirve para ${unique.slice(0, -1).join(", ")} y ${unique.at(-1)}`;
}

/** GET /inventory/device-models/suggest → { models, proposal }. */
export function parseDeviceSuggest(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.models) || !object(result.proposal) || !text(result.proposal.brand) || !text(result.proposal.model)) invalid("las sugerencias de modelos");
  return {
    models: result.models.map(raw => { const model = parseModel(raw); if (!model) invalid("un modelo"); return { ...model, alias: text(raw.alias) ? raw.alias : null }; }),
    proposal: { brand: result.proposal.brand, model: result.proposal.model, brandExists: result.proposal.brandExists === true },
  };
}
/**
 * What «Agregar modelo» offers for the text written: the account's models first, and «Crear "…"» when none of them has exactly
 * that name (by name or alias, as the search: no accents, capitals nor spaces).
 */
export function suggestionOptions(query, suggest, existingIds = []) {
  const key = compactKey(query);
  const taken = new Set(existingIds);
  const models = suggest.models.filter(model => !taken.has(model.modelId));
  const exact = suggest.models.some(model => [model.name, model.alias ?? "", `${model.brand} ${model.name}`, `${model.brand} ${model.alias ?? ""}`].some(name => compactKey(name) === key));
  return { models, create: key && !exact && suggest.proposal.model.trim() ? { brand: suggest.proposal.brand, model: suggest.proposal.model, brandExists: suggest.proposal.brandExists } : null };
}
const FROM = "ÁÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇáàâäãéèêëíìîïóòôöõúùûüñç", TO = "AAAAAEEEEIIIIOOOOOUUUUNCaaaaaeeeeiiiiooooouuuunc";
/** The compact form of the search of Inventario (lowercase, no accents nor spaces). */
export function compactKey(value) {
  let translated = "";
  for (const character of String(value ?? "")) { const index = FROM.indexOf(character); translated += index === -1 ? character : TO[index]; }
  return translated.toLowerCase().replace(/[^a-z0-9]+/g, "");
}
/** The body of «Crear "Samsung A37"»: brand and model by name (the API reuses them when they exist). Null: something is missing. */
export function createBody(brand, model) {
  const cleanBrand = brand.trim().replace(/\s+/g, " "), cleanModel = model.trim().replace(/\s+/g, " ");
  if (!cleanBrand || !cleanModel || cleanBrand.length > 100 || cleanModel.length > 160) return null;
  return { brandName: cleanBrand, modelName: cleanModel };
}

const parseVariants = raw => Array.isArray(raw) ? raw.map(row => { if (!object(row) || !text(row.id)) invalid("una variante"); return { id: row.id, compatibleModels: parseCompatibleModels(row.compatibleModels) }; }) : invalid("las variantes");
/** POST /inventory/compatibilities → the model, what was created and the variants with their models. */
export function parseCompatibilityAdd(value) {
  const result = value?.result?.result;
  if (!object(result) || !parseModel(result.model) || !int(result.added) || !int(result.alreadyThere)) invalid("la compatibilidad");
  return { model: parseModel(result.model), created: { brand: result.created?.brand === true, model: result.created?.model === true }, added: result.added, alreadyThere: result.alreadyThere, variants: parseVariants(result.variants) };
}
/** POST /inventory/variants/:id/compatibilities/remove. */
export function parseCompatibilityRemove(value) {
  const result = value?.result?.result;
  if (!object(result) || typeof result.removed !== "boolean" || !object(result.variant)) invalid("la compatibilidad");
  return { removed: result.removed, variant: parseVariants([result.variant])[0] };
}
/** GET /inventory/variants/:id/compatibilities/history. */
export function parseCompatibilityHistory(value) {
  const result = value?.result;
  if (!object(result) || !Array.isArray(result.items) || typeof result.hasMore !== "boolean") invalid("el historial");
  return { items: result.items.map(item => {
    if (!object(item) || !text(item.id) || !text(item.occurredAt) || !["ADDED", "REMOVED"].includes(item.action) || !text(item.model)) invalid("el historial");
    return { id: item.id, occurredAt: item.occurredAt, action: item.action, model: item.model };
  }), hasMore: result.hasMore };
}
/** One line of «Historial»: «Agregaste A37» / «Quitaste A37». */
export const historyText = item => `${item.action === "ADDED" ? "Agregaste" : "Quitaste"} ${item.model || "un modelo"}`;

/** The message after adding: what happened, in plain words. */
export function addedText(result, label) {
  const name = label ?? modelLabel(result.model);
  if (!result.added) return result.alreadyThere === 1 ? `Esa variante ya servía para ${name}.` : `Esas variantes ya servían para ${name}.`;
  const created = result.created.model ? ` Creamos el modelo ${name}.` : "";
  const already = result.alreadyThere ? ` ${result.alreadyThere} ya ${result.alreadyThere === 1 ? "lo tenía" : "lo tenían"}.` : "";
  return `${result.added === 1 ? "Una variante ahora sirve" : `${result.added} variantes ahora sirven`} para ${name}.${created}${already}`;
}
/** After «Confirmar» on a model «sin confirmar». */
export const confirmedText = label => `${label} confirmado: ya se ve en la tienda.`;
/** The line under the models of a variant: what the store shows (names and aliases, only the confirmed ones). Empty without models. */
export function storeNote(models) {
  if (!models.length) return "";
  const pending = models.filter(model => model.pending).length;
  if (!pending) return "Se ve en la tienda: la encuentran por estos modelos y sus otros nombres.";
  if (pending === models.length) return "Los modelos sin confirmar no se ven en la tienda: confírmalos para que se vean.";
  return "Se ve en la tienda, salvo los modelos sin confirmar.";
}
/** The text when too many variants are chosen (before calling the API). */
export const limitText = count => `Elegiste ${count} variantes. Puedes agregar un modelo a hasta ${COMPATIBILITY_MAX} a la vez.`;
