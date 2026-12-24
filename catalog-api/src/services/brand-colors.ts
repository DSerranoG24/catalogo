/**
 * M-1 (docs/catalog-contract.md, 13.2): the colours of a store with its own brand. Pure rules, the same as lib/store-brand.mjs of the panel
 * (which shows them while the owner chooses); both are tested with the same table of cases. The server has the last word.
 */
export type BrandBackground = "DARK" | "LIGHT";
export const HEX = /^#[0-9A-F]{6}$/;
type Rgb = [number, number, number];

/** The page of each background, and the dark cover, where the offers and the calls to action go in both. */
export const PAGE: Record<BrandBackground, string> = { DARK: "#070B18", LIGHT: "#F5F7FC" };
export const COVER = "#0E1630";
/** The text of a button is one of these; black is only for the few middle tones where the first two fall short. */
const TEXTS = ["#FFFFFF", "#070B18", "#000000"];
export const TEXT_CONTRAST = 4.5;
const ALMOST = 4.3;
/** A button or an active element must be told apart from what is behind it (WCAG 1.4.11). */
export const SHAPE_CONTRAST = 3;

const rgb = (hex: string): Rgb => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
const toHex = (color: number[]) => `#${color.map(value => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map(value => { const part = value / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(left: string, right: string) {
  const [light, dark] = [luminance(left), luminance(right)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}
const mix = (from: string, to: string, share: number) => { const target = rgb(to); return toHex(rgb(from).map((value, index) => value + (target[index]! - value) * share)); };
/** The closest colour, towards white or black, that reaches the contrast. Itself when it already does. */
export function readable(color: string, behind: string, wanted: number) {
  if (contrast(color, behind) >= wanted) return color;
  const end = luminance(behind) < 0.18 ? "#FFFFFF" : "#000000";
  for (let share = 1; share < 100; share++) { const next = mix(color, end, share / 100); if (contrast(next, behind) >= wanted) return next; }
  return end;
}

/**
 * A button of a colour: how it is filled and its text, always at least 4.5:1. White is what a strong colour expects, so one that misses
 * by a hair (#2F6BFF gives 4.497:1) is filled a touch darker, which the eye does not see, instead of taking black letters.
 */
export function buttonOf(color: string) {
  const [white, night] = TEXTS.map(text => contrast(text, color)) as [number, number, number];
  if (white >= ALMOST) return { fill: readable(color, TEXTS[0]!, TEXT_CONTRAST), text: TEXTS[0]! };
  return { fill: color, text: night >= TEXT_CONTRAST ? TEXTS[1]! : TEXTS[2]! };
}

export type BrandColors = { brand: string; accent: string; background: BrandBackground };
export type ColorProblem = { field: "brand" | "accent"; message: string; suggestion: string };
/** Why a colour cannot be used, in the owner's words, with the closest one that can. */
export function colorProblems({ brand, accent, background }: BrandColors): ColorProblem[] {
  const problems: ColorProblem[] = [];
  if (contrast(brand, PAGE[background]) < SHAPE_CONTRAST) problems.push({ field: "brand", suggestion: readable(brand, PAGE[background], SHAPE_CONTRAST),
    message: background === "DARK" ? "Este color de marca es muy oscuro para el fondo oscuro: los botones no se verían." : "Este color de marca es muy claro para el fondo claro: los botones no se verían." });
  if (contrast(accent, COVER) < SHAPE_CONTRAST) problems.push({ field: "accent", suggestion: readable(accent, COVER, SHAPE_CONTRAST),
    message: "Este color de resalte es muy oscuro: sobre la portada no se vería. Usa uno más claro." });
  return problems;
}
