import type { PublicProduct } from "./api";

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
