// Inventario I-10 (docs/inventory-v2-contract.md, 9.15): «También sirve para». Pure rules shared by the repository, the routes and the tests.
import { searchNormalize, searchTerms } from "./inventory-v2";

/**
 * A compatible model of a variant as the panel and the store see it: no evidence. `labels` are its names (canonical first). `pending`:
 * still PENDING (from the old screen); the panel shows it «sin confirmar» and the store does not show it (contract 9.15).
 */
export type CompatibleModel = { modelId: string; name: string; brand: string; labels: string[]; pending: boolean };

/** The evidence of a compatibility added from «También sirve para»: the seller's own test (contract 9.15). Never personal data. */
export const SIMPLE_EVIDENCE = { evidenceType: "SELLER_TEST" as const, note: "Agregada por el dueño en «También sirve para»." };
/** The reason of a compatibility taken out from «También sirve para» (the base asks for one of 3 characters or more). */
export const SIMPLE_REMOVAL_REASON = "Quitada por el dueño en «También sirve para».";
/** At most 100 variants per operation, as the quick creation (I-9). */
export const COMPATIBILITY_VARIANTS_MAX = 100;
/**
 * I-10b: at most 30 models per variant in a quick creation, the import and «Compatibilidades por modelo», its own and those of all the rows
 * together (owner's decision of 14/12/2026, 10; raised to 30 in I-14 at the owner's request, 22/12/2026). Only code: the database has no limit.
 */
export const VARIANT_MODELS_MAX = 30;
/** I-10c: variants per page of «Compatibilidades por modelo» (the panel reads them all before choosing). */
export const CANDIDATES_PAGE = 200;
/** I-10b: names per request of «which models are these» (the panel asks in parts). */
export const RESOLVE_NAMES_MAX = 200;

/**
 * I-10b: how two brand or model names are compared: without capitals, accents nor repeated spaces. Signs count: «S20» and «S20+» are
 * different phones (the search key drops them, so it is not used here).
 */
export const deviceNameFold = (value: string) => value.normalize("NFD").replace(/\p{Mn}/gu, "").trim().replace(/\s+/g, " ").toLowerCase();
type KnownName = { label: string; normalizedKey: string; isCanonical: boolean; retired: boolean };
/** The name that already exists: first the same one (as the base keeps it), then one in use that differs only in accents. */
export function findKnownName<T extends KnownName>(rows: T[], label: string, key: string): T | undefined {
  const fold = deviceNameFold(label), alike = rows.filter(row => !row.retired && deviceNameFold(row.label) === fold);
  return rows.find(row => row.normalizedKey === key) ?? alike.find(row => row.isCanonical) ?? alike[0];
}
/** A model in use with all its names and those of its brand (the canonical first). */
export type KnownModel = { modelId: string; brandId: string; names: string[]; brandNames: string[] };
/**
 * Which model a written or pasted text is: «Samsung A37» (brand and name) or just its name when only one model has it. Otherwise what
 * would be created: the first word is the brand, and it is reused when the account has it.
 */
export function resolveDeviceNames(texts: string[], models: KnownModel[], brands: { names: string[] }[]) {
  const full = new Map<string, Set<KnownModel>>(), short = new Map<string, Set<KnownModel>>();
  const add = (map: typeof full, key: string, model: KnownModel) => { const set = map.get(key) ?? new Set(); set.add(model); map.set(key, set); };
  for (const model of models) for (const name of model.names) {
    add(short, deviceNameFold(name), model);
    for (const brand of model.brandNames) add(full, deviceNameFold(`${brand} ${name}`), model);
  }
  const only = (set: Set<KnownModel> | undefined) => set?.size === 1 ? [...set][0] : undefined;
  return texts.map(text => {
    const key = deviceNameFold(text), known = only(full.get(key)) ?? only(short.get(key)), proposal = splitDeviceName(text);
    const brand = proposal.brand ? brands.find(row => row.names.some(name => deviceNameFold(name) === deviceNameFold(proposal.brand))) : undefined;
    return { name: text, model: known ? { modelId: known.modelId, name: known.names[0]!, brand: known.brandNames[0] ?? "" } : null,
      proposal: { brand: brand?.names[0] ?? proposal.brand, model: proposal.model, brandExists: Boolean(brand) } };
  });
}

/**
 * «Samsung A37» → brand «Samsung», model «A37»: the first word is the brand, the rest the model. With one word there is no brand
 * (the form asks for it). The form can change the brand before saving.
 */
export function splitDeviceName(text: string) {
  const words = text.normalize("NFC").trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return { brand: "", model: words.join(" ") };
  return { brand: words[0]!, model: words.slice(1).join(" ") };
}

/** Whether the search text names this model: a name or alias contains the compact text, or every word of it (as the search key). */
export function modelMatches(model: Pick<CompatibleModel, "labels" | "brand">, q: string) {
  const { compact, words } = searchTerms(q);
  if (!compact) return false;
  const keys = model.labels.flatMap(label => [searchNormalize(label), searchNormalize(`${model.brand} ${label}`)]);
  return keys.some(key => key.includes(compact)) || (words.length > 1 && keys.some(key => words.every(word => key.includes(word))));
}
/** The models of a variant that the search text names: «sirve para A37». */
export const matchedModels = (models: CompatibleModel[], q: string | undefined) => q ? models.filter(model => modelMatches(model, q)).map(model => model.name) : [];
/** What the panel and the store get of a compatible model. */
export const compatibleView = (model: Omit<CompatibleModel, "labels">) => ({ modelId: model.modelId, name: model.name, brand: model.brand, pending: model.pending });
/** The names the store searches a model by: each name and alias, and also with the brand before it («Samsung A37»). */
export function storeLabels(model: Pick<CompatibleModel, "labels" | "brand">) {
  const brand = model.brand.trim();
  const withBrand = brand ? model.labels.filter(label => !searchNormalize(label).startsWith(searchNormalize(brand))).map(label => `${brand} ${label}`) : [];
  return [...new Set([...model.labels, ...withBrand])];
}
