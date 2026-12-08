export function normalizeWhatsappPhone(value: string | null | undefined, country?: string): string | null;
export function whatsappInput(value: string, country?: string): { phone: string | null; error: string };
export function whatsappText(phone: string): string;
