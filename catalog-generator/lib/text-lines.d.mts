type Weight = 400 | 700 | 900;
export function linesOf(text: string, options: { weight: Weight; size: number; spacing?: number; width: number }): number;
export const PHONES: number[];
export function reserveLines(text: string, options: { weight: Weight; phone: { size: number; spacing?: number; margins: number }; computer: { size: number; spacing?: number; width: number } }): Record<string, number>;
