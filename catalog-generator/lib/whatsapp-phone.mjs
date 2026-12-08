/**
 * A WhatsApp number as +<country><number>, or null when it cannot be one. With «+», any country. Without it, only a Colombian mobile,
 * and only when the business is in Colombia: the local numbers of other countries are a debt (docs/catalog-contract.md, 4.7).
 * Same rule as catalog-api/src/services/whatsapp-phone.ts.
 */
export function normalizeWhatsappPhone(value, country = "CO") {
  const text = String(value ?? "").trim().replace(/[\s().-]/g, "");
  if (text.startsWith("+57")) return /^\+57\d{10}$/.test(text) ? text : null;
  if (text.startsWith("+")) return /^\+[1-9]\d{7,14}$/.test(text) ? text : null;
  if (country !== "CO") return null;
  return /^3\d{9}$/.test(text) ? `+57${text}` : /^573\d{9}$/.test(text) ? `+${text}` : null;
}
/** What is written in a WhatsApp field. Empty, or only the code, is no number. */
export function whatsappInput(value, country = "CO") {
  if (/^\+?\d{0,3}$/.test(value.replace(/[\s().-]/g, ""))) return { phone: null, error: "" };
  const phone = normalizeWhatsappPhone(value, country);
  return phone ? { phone, error: "" } : { phone: null, error: country === "CO" ? "Escribe un celular de 10 dígitos, o el número con + y el código del país." : "Escribe el número con + y el código del país." };
}
/** «+573001234567» → «+57 300 123 4567». The numbers of other countries stay as they are. */
export const whatsappText = phone => /^\+57\d{10}$/.test(phone) ? phone.replace(/^\+57(\d{3})(\d{3})(\d{4})$/, "+57 $1 $2 $3") : phone;
