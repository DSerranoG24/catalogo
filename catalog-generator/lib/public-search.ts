import type { PublicProduct, PublicVariant } from "./api";
import { variantText } from "./public-store";

const plain = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("es");
/**
 * The search of the store: every word, without accents nor capitals, in the name, the brand, the description, the category and (C-6) the
 * labels of the variants shown and (I-10) the names and aliases of the models they also fit. Never in a SKU, a barcode or the search key of Inventario: the API does not send them.
 */
export function matchesStoreSearch(product: PublicProduct, query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const searchable = plain([product.name, product.brand, product.model, product.description, product.category?.name, ...(product.variantLabels ?? []), ...(product.modelNames ?? [])].filter(Boolean).join(" "));
  return words.every(word => searchable.includes(word));
}

// ---- The selector of variants (C-9) ----

/** Up to these, the page shows every variant as before; with more, it has a search and shows these first. */
export const MANY_VARIANTS = 12;
/** Without accents, capitals, spaces, hyphens or other signs: «note13» is in «Redmi Note 13». The + stays: «S23+» is not «S23». */
const compact = (value: string) => plain(value).replace(/[^\p{L}\p{N}+]+/gu, "");
/**
 * The texts a variant is found by: only the label the buyer sees. Extension point: to find it also by the models it fits (I-10: «A37»
 * finds the forro «A36»), add `...variant.compatibleModels` here.
 */
const variantSearchTexts = (variants: PublicVariant[], variant: PublicVariant): string[] => [variantText(variants, variant.id)];
/** The variants with every word of the query, the sold-out ones last. `searching`: the query has something to look for. */
export function searchVariants(variants: PublicVariant[], query: string) {
  const words = query.split(/\s+/).map(compact).filter(Boolean);
  const found = variants.filter(variant => {
    const texts = variantSearchTexts(variants, variant).map(compact).join(" ");
    return words.every(word => texts.includes(word));
  });
  return { searching: words.length > 0, found: [...found.filter(item => item.availability !== "OUT"), ...found.filter(item => item.availability === "OUT")] };
}
