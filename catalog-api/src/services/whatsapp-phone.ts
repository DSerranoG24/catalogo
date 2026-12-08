/**
 * A WhatsApp number as +<country><number>, or null when it cannot be one. With «+», any country. Without it, only a Colombian mobile,
 * and only when the business is in Colombia: the local numbers of other countries are a debt (docs/catalog-contract.md, 4.7).
 * The panel has the same rule in lib/whatsapp-phone.mjs.
 */
export function normalizeWhatsappPhone(value: string, country: string) {
  const text = value.trim().replace(/[\s().-]/g, "");
  if (text.startsWith("+57")) return /^\+57\d{10}$/.test(text) ? text : null;
  if (text.startsWith("+")) return /^\+[1-9]\d{7,14}$/.test(text) ? text : null;
  if (country !== "CO") return null;
  return /^3\d{9}$/.test(text) ? `+57${text}` : /^573\d{9}$/.test(text) ? `+${text}` : null;
}
