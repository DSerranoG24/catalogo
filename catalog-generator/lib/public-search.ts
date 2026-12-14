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
/** `fits`: the models the variant was found by when its own label does not match («Sirve para Galaxy A37», I-10). */
export type FoundVariant = { variant: PublicVariant; fits: string[] };
/**
 * The variants whose label, or one of the models they also fit, has every word of the query. A model is also found by its alias and
 * its brand («Samsung A37», C-9b), and shown by its name. The ones found by their label go first, and
 * the sold-out ones last. `searching`: the query has something to look for.
 */
export function searchVariants(variants: PublicVariant[], query: string) {
  const words = query.split(/\s+/).map(compact).filter(Boolean);
  // Each text apart: «Redmi 13» is not a «Redmi 12» that fits a «Galaxy A13».
  const matches = (text: string) => { const value = compact(text); return words.every(word => value.includes(word)); };
  const rows = variants.flatMap((variant): (FoundVariant & { order: number })[] => {
    const own = matches(variantText(variants, variant.id)), fits = own ? [] : variant.modelLabels.filter(model => model.labels.some(matches)).map(model => model.name);
    return own || fits.length ? [{ variant, fits, order: (variant.availability === "OUT" ? 2 : 0) + (own ? 0 : 1) }] : [];
  });
  return { searching: words.length > 0, found: rows.sort((left, right) => left.order - right.order).map(({ variant, fits }): FoundVariant => ({ variant, fits })) };
}
