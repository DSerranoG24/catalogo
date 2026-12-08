export const ALREADY_CONVERTED: string;
export const HISTORY_PATH: string;
export function saleHref(saleId: string): string;
export class ConversionKeys {
  keyFor(fingerprint: string, newId: () => string): string;
  complete(fingerprint: string): void;
}
export function isDefinitiveFailure(error: unknown): boolean;
export type ConversionFailure =
  | { kind: "alreadyConverted"; message: string; saleId: string | null }
  | { kind: "priceConfirmation"; lines: { productName: string; orderPrice: string; currentPrice: string }[] }
  | { kind: "message"; message: string }
  | { kind: "unitsRequired"; lines: { inventoryItemId: string; quantity: number }[] }
  | { kind: "unitTaken"; message: string; unitIds: string[] };
export function conversionFailure(error: unknown): ConversionFailure;
export function convertOrder<Sale>(options: {
  keys: ConversionKeys;
  send: (path: string, body: Record<string, unknown>) => Promise<{ sale: Sale; idempotent?: boolean }>;
  orderId: string;
  mode: "DRAFT" | "CONFIRMED";
  acceptPriceDifference: boolean;
  units?: { inventoryItemId: string; unitIds: string[] }[];
  newId?: () => string;
}): Promise<{ ok: true; sale: Sale; idempotent: boolean } | { ok: false; failure: ConversionFailure }>;
