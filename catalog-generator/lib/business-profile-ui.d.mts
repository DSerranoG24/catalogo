import type { Failure } from "./sales-ui.mjs";

export type BusinessField = "businessName" | "country" | "description" | "whatsappPhone" | "whatsappMessage" | "phone" | "email" | "address" | "businessHours" | "mapUrl" | "instagramUrl" | "facebookUrl" | "tiktokUrl" | "nit" | "quotationTerms";
export type BusinessProfile = { businessName: string; country: string; logoUrl: string | null } & Record<Exclude<BusinessField, "businessName" | "country">, string | null>;
export type Business = { saved: boolean; version: number; profile: BusinessProfile };
export type BusinessForm = Record<BusinessField, string>;
export type BusinessErrors = Partial<Record<BusinessField, string>>;
export const BUSINESS_PATH: string;
export function parseBusiness(value: unknown): Business;
export function parseSavedBusiness(value: unknown): Business;
export function businessForm(profile: BusinessProfile): BusinessForm;
export function sameForm(a: BusinessForm, b: BusinessForm): boolean;
export function businessErrors(form: BusinessForm): BusinessErrors;
export function businessBody(form: BusinessForm): Record<string, string | null>;
export function fieldErrors(details: unknown): BusinessErrors;
export function countryOptions(current?: string): { code: string; name: string }[];
export function businessFailure(error: unknown): Failure;
