import type { BrandColors, DesignData, SavedBrand, StoreBrand } from "./store-brand.mjs";

export const BRAND_SHORTCUTS: ({ id: string; name: string } & BrandColors)[];
export function previewDesign(brand: StoreBrand, data: DesignData): unknown;
export function parseBrand(value: unknown): SavedBrand;
export function parseDesignData(value: unknown): DesignData;
export function brandProblems(brand: StoreBrand): Record<string, string>;
export function exampleTexts(brand: StoreBrand): StoreBrand;
