// M-1 (docs/catalog-contract.md, 13.5): how many lines a text takes with the letter of the site, known before that letter arrives. The store reserves
// them, so that nothing moves when it takes the place of the letter of the phone. Widths of app/fonts/InterVariable.woff2 in thousandths of the size,
// from the space to «~», two digits in base 36 each; without kerning, which only makes a line shorter.
const WIDTHS = {
  400: "7s7ycwhkhtr6hv8aa3a3dwid7ycr7y9zhib9gwh5hxghh7foh6h77y8cididide8quj5i6kak1gpgdkqkm7gfuinfop2kwl8hql8hvhthxknj5rcixiuhga39za3d2co8wflgzfugzg6a8h0ge6p6pf86pobgegmgzgzafem93geflmof5flfabt98btid",
  700: "637fdmhii5qji47y9i9if1ic7cci7ca9i7b3gthdidgthdfhhbhd7c7gicicicfps1k1i0k9jmgwg7kjk57cfrj9fjp2kdkwhnkyi4i5hvjqjvryjnjfht9ia99id0d88nfjgtfngtftahgtgi6z6zfh6zoqgigcgtgtakepa8gifomxf6foeuce9sceic",
  900: "547ierhyj1saiw7y9z9zghiu7ecr7eb0iybhhihqj6h8hyg3huhy7e7fiuiuiugssrl8i2k9jrhkgtkkk77tg9k9fzppkikqi0kqiij1i8jlkustklkai49zb09zdgdp9hg7hdg7hdg7buhdh67r7sgb7rpmh6gvhdhdbkfjbmh6geobfngefldiaudiiu",
};
const advance = (letter, weight) => { const at = letter.charCodeAt(0) - 32; return at >= 0 && at < 95 ? parseInt(WIDTHS[weight].slice(at * 2, at * 2 + 2), 36) / 1000 : letter.codePointAt(0) > 0x2000 ? 1.25 : 0.6; };
/** `size`, `spacing` and `width` in pixels. A word that does not fit in a line is cut, as `overflow-wrap: anywhere` does. */
export function linesOf(text, { weight, size, spacing = 0, width }) {
  const measure = word => [...word.normalize("NFD").replace(/[\u0300-\u036f]/g, "")].reduce((sum, letter) => sum + advance(letter, weight) * size + spacing, 0), space = measure(" ");
  let lines = 1, used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const wide = measure(word);
    if (used && used + space + wide <= width) { used += space + wide; continue; }
    if (used) lines++;
    const extra = Math.ceil(wide / width) - 1; if (extra > 0) lines += extra;
    used = wide - Math.max(0, extra) * width;
  }
  return lines;
}
/** The narrowest phone of each step of TecnologicaTemplate.module.css (`.fit`); the last step is a computer. */
export const PHONES = [320, 360, 375, 390, 412];
/** `phone` and `computer`: the letter there, and the width of the text (on a phone, what the screen loses in margins). */
export const reserveLines = (text, { weight, phone, computer }) => Object.fromEntries([...PHONES.map(screen => linesOf(text, { weight, ...phone, width: screen - phone.margins })), linesOf(text, { weight, ...computer })].map((lines, at) => [`--n${at}`, lines]));
