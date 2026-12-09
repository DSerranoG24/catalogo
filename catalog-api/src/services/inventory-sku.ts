/**
 * I-8b: automatic SKU of a variant (docs/inventory-v2-contract.md, 9.11). Built from short forms of the reference name and of each
 * attribute value, without accents, in capitals and with hyphens: «Forro iPhone 13 Pro» + «Mármol negro» → FORIP13PR-MARN.
 * Unique per owner: a base already taken (in the account or earlier in the same list) gets -2, -3… The owner can edit it.
 */
export const SKU_MAX = 80;

const words = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().split(" ").filter(Boolean);

/** Name: the first word with 3 letters, the others with 2; a word with digits stays whole («13», «20W», «A15»). At most 12 characters. */
export function nameCode(name: string) {
  const parts = words(name).map((word, index) => /\d/.test(word) ? word.slice(0, 5) : word.slice(0, index === 0 ? 3 : 2));
  return parts.join("").slice(0, 12) || "SKU";
}
/** A value: one word gives 4 letters; several give 3 of the first and 1 of each other; a word with digits stays whole («128 GB» → 128G). At most 6. */
export function valueCode(value: string) {
  const list = words(value);
  if (!list.length) return "";
  if (list.length === 1) return /\d/.test(list[0]!) ? list[0]!.slice(0, 6) : list[0]!.slice(0, 4);
  return list.map((word, index) => /\d/.test(word) ? word : word.slice(0, index === 0 ? 3 : 1)).join("").slice(0, 6);
}
export function skuBase(name: string, attributes: { value: string }[]) {
  return [nameCode(name), ...attributes.map(pair => valueCode(pair.value)).filter(Boolean)].join("-").slice(0, SKU_MAX);
}
/** The first free form of `base`: itself, then base-2, base-3… (case does not matter: SKUs are kept in capitals). */
export function freeSku(base: string, taken: Set<string>) {
  if (!taken.has(base.toUpperCase())) return base;
  for (let suffix = 2; ; suffix++) {
    const end = `-${suffix}`, candidate = `${base.slice(0, SKU_MAX - end.length)}${end}`;
    if (!taken.has(candidate.toUpperCase())) return candidate;
  }
}
export type SkuRow = { attributes: { value: string }[]; sku?: string | null };
export type SkuSuggestion = { sku: string; generated: boolean; available: boolean; reason: "TAKEN" | "REPEATED" | null };
/**
 * Suggestions for a list: a written SKU is checked (taken in the account, or repeated in the list); an empty one gets a free one that
 * also avoids every written SKU and every one generated before it. `taken`: the SKUs of the account, in capitals.
 */
export function suggestSkus(name: string, rows: SkuRow[], taken: Set<string>): SkuSuggestion[] {
  const written = rows.map(row => row.sku?.trim().toUpperCase() || null);
  const used = new Set([...taken, ...written.filter((sku): sku is string => sku !== null)]);
  const counts = new Map<string, number>();
  for (const sku of written) if (sku) counts.set(sku, (counts.get(sku) ?? 0) + 1);
  return rows.map((row, index) => {
    const sku = written[index];
    if (sku) {
      const reason = taken.has(sku) ? "TAKEN" : (counts.get(sku) ?? 0) > 1 ? "REPEATED" : null;
      return { sku, generated: false, available: reason === null, reason };
    }
    const fresh = freeSku(skuBase(name, row.attributes), used);
    used.add(fresh.toUpperCase());
    return { sku: fresh, generated: true, available: true, reason: null };
  });
}
/** The bases a list may need, for one query of the account's SKUs (the base itself or the base with a suffix). */
export const skuBases = (name: string, rows: SkuRow[]) => [...new Set(rows.map(row => skuBase(name, row.attributes)))];
