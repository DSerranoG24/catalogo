// Inventario I-10c (docs/inventory-v2-contract.md, 9.17): which variants are «of» a phone model by their name. Pure rule.
// Whole words only, compared without accents, capitals nor spaces: «A36» is in «Forro Samsung A 36 · Negro», never in «A36s» nor «A365».
import { deviceNameFold } from "./item-compatibilities";

/** The words that name a family of phones: they may be written or not («Galaxy A36», «Samsung A36» and «A36» are the same one). */
const LINES: Record<string, string> = { samsung: "samsung", galaxy: "samsung", motorola: "motorola", moto: "motorola", apple: "apple", iphone: "apple", google: "google", pixel: "google" };
/** Other brands: one of them just before the model, or in the product's name, means another phone («Redmi A3» is not the Samsung A3). */
const BRANDS = new Set(["xiaomi", "redmi", "poco", "huawei", "honor", "oppo", "realme", "vivo", "tecno", "infinix", "nokia", "zte", "itel", "oneplus", "alcatel", "tcl", "lg", "sony", "asus", "lenovo"]);
const familyOf = (word: string | undefined): string | null => word === undefined ? null : LINES[word] ?? (BRANDS.has(word) ? word : null);
/** Colours use this word («Rojo vivo»), so in a product's name it does not say the brand. */
const COLOUR_WORDS = new Set(["vivo"]);
/** Another product line before the same code: the tablet «Tab A9» is not the phone «A9». */
const OTHER_LINE = new Set(["tab", "tablet", "ipad", "pad", "watch", "buds", "book"]);
/** What makes it another phone right after the name («iPhone 13 Pro» is not «iPhone 13»), or a measure («a 36 W»). */
const ANOTHER = new Set(["+", "pro", "promax", "max", "plus", "ultra", "lite", "mini", "fe", "se", "neo", "prime", "power", "play", "fusion", "stylus", "turbo", "gt", "air", "edge", "core", "zoom", "active", "go", "fold", "flip",
  "4g", "5g", "lte", "s", "c", "t", "i", "r", "w", "v", "watts", "mah", "cm", "mm", "gb"]);
const isAnother = (word: string | undefined) => word !== undefined && (ANOTHER.has(word) || /^20\d\d$/.test(word));

/** Words without accents nor signs. The + stays when it ends a name («S23+»): it is another model. */
export const nameWords = (text: string) => deviceNameFold(text).replace(/(?<=[a-z0-9])(\s?\+$|\+(?![a-z0-9]))/g, " plus-sign ").split(/[^a-z0-9-]+|(?<!plus)-|-(?!sign)/)
  .filter(Boolean).map(word => word === "plus-sign" ? "+" : word);

export type MatchModel = { names: string[]; brandNames: string[] };
export type MatchVariant = { name: string; productName: string; productBrand: string | null; attributes: { name: string; value: string }[] };
type Core = { text: string; bare: boolean };

/** The model ready to be looked for: its names without the brand, and the words that are its brand. */
export function modelMatcher(model: MatchModel) {
  const brandWords = new Set(model.brandNames.flatMap(nameWords)), families = new Set([...brandWords].flatMap(word => familyOf(word) ?? []));
  for (const name of model.names) { const family = familyOf(nameWords(name)[0]); if (family) families.add(family); }
  const own = (word: string | undefined) => word !== undefined && (brandWords.has(word) || families.has(familyOf(word) ?? ""));
  const ownWords = [...new Set([...brandWords, ...Object.keys(LINES).filter(own), ...[...BRANDS].filter(own)])];
  /** «samsunggalaxy»: only words of the brand, written together. */
  const onlyOwn = (text: string): boolean => text === "" || ownWords.some(word => text.startsWith(word) && onlyOwn(text.slice(word.length)));
  const cores = new Map<string, Core>();
  for (const name of model.names) {
    const words = nameWords(name);
    while (words.length > 1 && (brandWords.has(words[0]!) || (LINES[words[0]!] !== undefined && families.has(LINES[words[0]!]!)))) words.shift();
    const text = words.join("");
    // «A36» says the phone by itself; «13», «13 Pro» or «Mini» need their brand.
    if (text) cores.set(text, { text, bare: /^[a-z].*\d/.test(text) });
  }
  /** `from`: the word where the part that must name the model starts. `value`: the limits of that part when it is a whole value. */
  function inWords(words: string[], from: number, context: { own: boolean; other: boolean }, value?: { start: number; end: number }) {
    for (const core of cores.values()) for (let start = 0; start < words.length; start++) {
      let text = "";
      for (let end = start; end < words.length && text.length <= core.text.length + 40; end++) {
        text += words[end];
        if (end < from || !text.endsWith(core.text) || !onlyOwn(text.slice(0, -core.text.length)) || isAnother(words[end + 1])) continue;
        const before = words[start - 1];
        if (text !== core.text || own(before)) return true;
        // «Forros Samsung y Motorola» · A36: at the start of a value, the product's own brand counts more than the word before.
        const crossing = context.own && start === value?.start;
        if ((familyOf(before) && !crossing) || (before && OTHER_LINE.has(before)) || (context.other && !context.own)) continue;
        if (core.bare || (context.own && value && start === value.start && end === value.end)) return true;
      }
    }
    return false;
  }
  return {
    /** To look the candidates up in the search key: every variant the rule accepts has one of these in it. */
    keys: [...cores.keys()].map(text => text.replaceAll("+", "")).filter(Boolean),
    matches(variant: MatchVariant) {
      const product = nameWords(variant.productName), about = [...product, ...nameWords(variant.productBrand ?? "")];
      const context = { own: about.some(own), other: about.some(word => familyOf(word) !== null && !COLOUR_WORDS.has(word)) };
      // With an attribute «Modelo», that one says which phone it is: «Forros A36 y A37» · A37 is not of the A36.
      const model = variant.attributes.find(pair => nameWords(pair.name).some(word => word === "modelo" || word === "modelos"));
      const parts = [...(model ? [model] : []), ...variant.attributes.filter(pair => pair !== model)].map(pair => nameWords(pair.value));
      const words = [...product, ...parts.flat()];
      if (model) return inWords(words, product.length, context, { start: product.length, end: product.length + parts[0]!.length - 1 });
      let at = product.length;
      for (const part of parts) { if (part.length && inWords(words, at, context, { start: at, end: at + part.length - 1 })) return true; at += part.length; }
      return inWords(words, 0, context) || (!variant.attributes.length && inWords(nameWords(variant.name), 0, context));
    },
  };
}
