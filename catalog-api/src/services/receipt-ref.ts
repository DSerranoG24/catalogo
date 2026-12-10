/**
 * S-2 (docs/s-1-diagnostico.md, section 6): an idempotency receipt written since S-2 keeps only identifiers, states,
 * quantities and amounts, never personal data (the C-7b rule of Agents.md). Repeating the operation answers by reading
 * the resources again by id. A receipt written before S-2 (the whole answer) is still replayed as it was stored.
 */
export const RECEIPT_FORMAT = 2 as const;

export type ReceiptRef = { receiptFormat: typeof RECEIPT_FORMAT } & Record<string, unknown>;

/** Plain JSON: BigInt amounts as decimal strings and dates as ISO text, the format replayed to clients. */
export const jsonSafe = <T = unknown>(value: unknown): T => JSON.parse(JSON.stringify(value, (_key, v) => typeof v === "bigint" ? v.toString() : v));

export function receiptRef(fields: Record<string, unknown>): ReceiptRef {
  return { receiptFormat: RECEIPT_FORMAT, ...jsonSafe<Record<string, unknown>>(fields) };
}

/** True for a receipt written since S-2. The answers stored before S-2 never have a `receiptFormat` key. */
export function isReceiptRef(value: unknown): value is ReceiptRef {
  return typeof value === "object" && value !== null && !Array.isArray(value) && (value as { receiptFormat?: unknown }).receiptFormat === RECEIPT_FORMAT;
}

/** The fields of a receipt without its format marker. */
export function refFields(ref: ReceiptRef): Record<string, unknown> {
  const { receiptFormat: _format, ...fields } = ref;
  return fields;
}

/** Text field of a receipt (an id or a stored amount as a decimal string). */
export function refText(ref: ReceiptRef, key: string): string {
  const value = ref[key];
  if (typeof value !== "string") throw new Error("RECEIPT_FORMAT_INVALID");
  return value;
}
